import { ContractFunctionRevertedError, decodeAbiParameters, encodeAbiParameters, encodeErrorResult, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { intentsAbiV2, KNOWN_SETTLERS, TaoIntents, TYPEHASH_16AE, TYPEHASH_9737, TYPEHASH_V2, type TaoIntentsOptions } from "../src";
import { inputOrderDataParams, inputOrderData9737Params, inputOrderDataV2Params, subtensorDataParams } from "../src/abi";
import { encodeTransferTao } from "../src/order-data";
import { parseSubstrateAddress } from "../src/substrate";
import { requestQuoteDeadlineMs } from "../src/quoter";
import { ETH_INTENTS, jsonResponse, mockPublicClient, mockWalletClient, NOW, openLog, quoterBody, USER } from "./helpers";

/** Ethereum's `TYPEHASH_9737` settler, the built-in default. */
const NEW_SETTLER: Address = ETH_INTENTS;
/** Ethereum's `TYPEHASH_16AE` settler, the one being migrated away from. */
const OLD_SETTLER: Address = "0x2831Ea5524f171735aF8FEB2e331821bef176C8A";
/** Subtensor EVM's `TYPEHASH_16AE` settler. */
const OLD_SETTLER_964: Address = "0x24834012973b6e70997a23C7aAB01481d46CB8E1";
const REFUND_TO: Address = "0x4444444444444444444444444444444444444444";
const QUOTE = { originChainId: 1, destinationChainId: 964, outputToken: "TAO", amount: "100", user: USER } as const;

/** The Quoter's answer to the SDK's settler lookup: an indicative quote naming the settler as `approvalSpender`. */
function spender(address: Address | undefined, status = 200) {
  return () => jsonResponse(status === 200 ? { ...quoterBody(), approvalSpender: address } : { message: "bad request" }, status);
}

function setup(opts: {
  lookup?: (body: { originChainId: string }) => Response | Promise<Response>;
  /** `approvalSpender` on the user's own quote. */
  quoted?: Address;
  settler?: Address;
  /** The destination settler its `Open` event names. */
  destinationSettler?: Address;
  chains?: TaoIntentsOptions["chains"];
  now?: () => number;
  /** What the origin settler reports as `ONCHAIN_ORDER_DATA_TYPEHASH`. */
  typehash?: Hex;
  /** The Quoter's answer to the user's own quote. */
  quoteBody?: ReturnType<typeof quoterBody>;
  allowance?: bigint;
} = {}) {
  const origin = mockPublicClient({
    typehash: opts.typehash,
    allowance: opts.allowance ?? 10n ** 12n,
    logs: [openLog({ fillDeadline: NOW + 300, destinationChainId: 964, address: opts.settler ?? NEW_SETTLER, destinationSettler: opts.destinationSettler })],
  });
  const dest = mockPublicClient();
  const lookup = vi.fn(opts.lookup ?? spender(NEW_SETTLER));
  // The lookup is the only quote asked for without a user.
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    return body.userAddress === undefined ? lookup(body) : jsonResponse({ ...(opts.quoteBody ?? quoterBody()), approvalSpender: opts.quoted });
  });
  const sdk = new TaoIntents({
    fetch: fetchMock as never,
    publicClients: { 1: origin.client as never, 964: dest.client as never },
    chains: opts.chains,
    now: opts.now ?? (() => NOW),
  });
  return { sdk, origin, dest, lookup };
}

function sentOrder(wallet: ReturnType<typeof mockWalletClient>) {
  const call = wallet.writeContract.mock.calls.map(([a]) => a as { functionName: string; address: Address; args: [{ orderData: `0x${string}` }] }).find((a) => a.functionName === "open")!;
  return { address: call.address, orderData: call.args[0].orderData };
}

describe("settler migration", () => {
  it("opens on the settler the Quoter names, refunding the user by default", async () => {
    const { sdk } = setup();
    const wallet = mockWalletClient();
    const quote = await sdk.getQuote(QUOTE);
    await sdk.open({ quote, wallet: wallet as never });

    const sent = sentOrder(wallet);
    expect(sent.address).toBe(NEW_SETTLER);
    const [d] = decodeAbiParameters(inputOrderData9737Params, sent.orderData);
    expect(d.refundTo).toBe(USER);
  });

  it("writes `refundTo` into the order", async () => {
    const { sdk } = setup();
    const wallet = mockWalletClient();
    const quote = await sdk.getQuote({ ...QUOTE, refundTo: REFUND_TO });
    expect(quote.refundTo).toBe(REFUND_TO);
    await sdk.open({ quote, wallet: wallet as never });
    const [d] = decodeAbiParameters(inputOrderData9737Params, sentOrder(wallet).orderData);
    expect(d.refundTo).toBe(REFUND_TO);
  });

  it("keeps the old order format on a TYPEHASH_16AE settler and refuses a different `refundTo` there", async () => {
    const { sdk } = setup({ lookup: spender(OLD_SETTLER), settler: OLD_SETTLER });
    const wallet = mockWalletClient();
    await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never });
    const sent = sentOrder(wallet);
    expect(sent.address).toBe(OLD_SETTLER);
    // The exact 13-field encoding, with no refund address appended.
    expect(encodeAbiParameters(inputOrderDataParams, decodeAbiParameters(inputOrderDataParams, sent.orderData))).toBe(sent.orderData);

    await expect(sdk.getQuote({ ...QUOTE, refundTo: REFUND_TO })).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });
    await expect(sdk.getQuote({ ...QUOTE, refundTo: USER })).resolves.toBeDefined();
  });

  it("falls back to the built-in settler, in its refundTo format, when the lookup fails", async () => {
    const { sdk } = setup({ lookup: spender(undefined, 400), settler: ETH_INTENTS });
    const wallet = mockWalletClient();
    await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never });
    const sent = sentOrder(wallet);
    expect(sent.address).toBe(ETH_INTENTS);
    expect(decodeAbiParameters(inputOrderData9737Params, sent.orderData)[0].refundTo).toBe(USER);
  });

  it("gives up on a lookup whose auth function hangs and uses the built-in settler", async () => {
    const lookupCalls: unknown[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      if (body.userAddress === undefined) lookupCalls.push(body);
      return jsonResponse(quoterBody());
    });
    // The first token request (the lookup's) never settles; later ones do.
    const auth = vi.fn().mockReturnValueOnce(new Promise<string>(() => {})).mockResolvedValue("token");
    const sdk = new TaoIntents({
      fetch: fetchMock as never,
      auth,
      quoterTimeoutMs: 20,
      quoterRetries: 0,
      publicClients: { 1: mockPublicClient().client as never, 964: mockPublicClient().client as never },
      now: () => NOW,
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = sdk.getQuote(QUOTE);
      await vi.advanceTimersByTimeAsync(requestQuoteDeadlineMs({ timeoutMs: 20, retries: 0 }));
      await expect(pending).resolves.toBeDefined();
    } finally {
      vi.useRealTimers();
    }
    expect(lookupCalls).toHaveLength(0);
    expect(auth).toHaveBeenCalledTimes(2);
  });

  it("refuses a settler it doesn't know", async () => {
    const { sdk } = setup({ lookup: spender(REFUND_TO) });
    await expect(sdk.getQuote(QUOTE)).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });
  });

  it("looks a chain up once for several calls", async () => {
    const { sdk, lookup } = setup();
    await sdk.getQuote(QUOTE);
    await sdk.getQuote(QUOTE);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("skips the lookup for a chain whose `intents` was set by hand", async () => {
    const { sdk, lookup } = setup({ chains: { 1: { intents: OLD_SETTLER } }, settler: OLD_SETTLER });
    const wallet = mockWalletClient();
    await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never });
    expect(lookup).not.toHaveBeenCalled();
    expect(sentOrder(wallet).address).toBe(OLD_SETTLER);
  });

  it("encodes for a hand-set settler with `orderTypehash`", async () => {
    const custom: Address = "0x5555555555555555555555555555555555555555";
    const { sdk } = setup({ chains: { 1: { intents: custom, orderTypehash: TYPEHASH_9737 } }, settler: custom });
    const wallet = mockWalletClient();
    await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never });
    const { orderData } = sentOrder(wallet);
    expect(encodeAbiParameters(inputOrderData9737Params, decodeAbiParameters(inputOrderData9737Params, orderData))).toBe(orderData);
  });

  it("tracks an order on the settlers the Quoter names for both chains", async () => {
    const { sdk, origin, dest, lookup } = setup({
      lookup: ({ originChainId }) => spender(originChainId === "964" ? OLD_SETTLER_964 : OLD_SETTLER)(),
    });
    const order = sdk.getOrder({ orderId: `0x${"ab".repeat(32)}`, originChainId: 1, destinationChainId: 964, fillDeadline: NOW + 300 });
    await order.getStatus();
    await order.getStatus();

    const readAt = (client: typeof origin.client, fn: string) =>
      client.readContract.mock.calls.map(([a]) => a as { functionName: string; address: Address }).find((a) => a.functionName === fn)!.address;
    expect(readAt(origin.client, "orderStatus")).toBe(OLD_SETTLER);
    expect(readAt(dest.client, "fillRecords")).toBe(OLD_SETTLER_964);
    expect(lookup).toHaveBeenCalledOnce(); // not per status check; the destination follows from the origin
  });

  it("asks again after a failed lookup only once the retry delay has passed", async () => {
    let now = NOW;
    const { sdk, lookup } = setup({ lookup: spender(undefined, 400), now: () => now });
    await sdk.getQuote(QUOTE);
    await sdk.getQuote(QUOTE);
    expect(lookup).toHaveBeenCalledOnce();
    now += 9;
    await sdk.getQuote(QUOTE);
    expect(lookup).toHaveBeenCalledOnce();
    now += 1;
    await sdk.getQuote(QUOTE);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("refuses an unlisted Quoter-named settler even with `orderTypehash` set", async () => {
    const unknown: Address = "0x7777777777777777777777777777777777777777";
    const chains = { 1: { orderTypehash: TYPEHASH_9737 } } as const;
    await expect(setup({ lookup: spender(unknown), chains }).sdk.getQuote(QUOTE)).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });

    const { sdk } = setup({ lookup: spender(undefined, 400), quoted: unknown, chains });
    const quote = await sdk.getQuote(QUOTE);
    const wallet = mockWalletClient();
    await expect(sdk.open({ quote, wallet: wallet as never })).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });

  it("refuses a hand-set settler whose on-chain order type isn't the configured one", async () => {
    const custom: Address = "0x5555555555555555555555555555555555555555";
    const { sdk } = setup({ chains: { 1: { intents: custom, orderTypehash: TYPEHASH_16AE } }, settler: custom });
    const wallet = mockWalletClient();
    // The mock settler reports TYPEHASH_9737.
    await expect(sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never })).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });
    expect(wallet.writeContract.mock.calls.some(([a]) => (a as { functionName: string }).functionName === "open")).toBe(false);
  });

  it("refuses `refundTo` set to the zero address or to the settler itself", async () => {
    const { sdk } = setup();
    await expect(sdk.getQuote({ ...QUOTE, refundTo: zeroAddress })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    await expect(sdk.getQuote({ ...QUOTE, refundTo: NEW_SETTLER })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  });

  it("can't have its settler list changed", () => {
    expect(() => (KNOWN_SETTLERS[TYPEHASH_9737][1] as Address[]).push(OLD_SETTLER)).toThrow(TypeError);
    expect(Object.isFrozen(KNOWN_SETTLERS[TYPEHASH_9737])).toBe(true);
  });

  describe("the settler the quote names", () => {
    it("is where the order goes when the lookup failed", async () => {
      const { sdk } = setup({ lookup: spender(undefined, 400), quoted: OLD_SETTLER, settler: OLD_SETTLER });
      const wallet = mockWalletClient();
      const quote = await sdk.getQuote(QUOTE);
      expect(quote.settler).toBe(OLD_SETTLER);
      await sdk.open({ quote, wallet: wallet as never });
      const sent = sentOrder(wallet);
      expect(sent.address).toBe(OLD_SETTLER);
      expect(encodeAbiParameters(inputOrderDataParams, decodeAbiParameters(inputOrderDataParams, sent.orderData))).toBe(sent.orderData);
    });

    it("wins over a different lookup answer", async () => {
      const { sdk } = setup({ lookup: spender(NEW_SETTLER), quoted: OLD_SETTLER, settler: OLD_SETTLER });
      const wallet = mockWalletClient();
      await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never });
      expect(sentOrder(wallet).address).toBe(OLD_SETTLER);
    });

    it("is ignored for a chain whose `intents` was set by hand", async () => {
      const { sdk } = setup({ chains: { 1: { intents: NEW_SETTLER } }, quoted: OLD_SETTLER });
      const wallet = mockWalletClient();
      await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never });
      expect(sentOrder(wallet).address).toBe(NEW_SETTLER);
    });
  });
});

describe("V2 settlers", () => {
  const V2_SETTLER: Address = "0x6666666666666666666666666666666666666666";
  const v2 = { chains: { 1: { intents: V2_SETTLER, orderTypehash: TYPEHASH_V2 } }, settler: V2_SETTLER, typehash: TYPEHASH_V2 } as const;
  const SS58 = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY";
  const COLDKEY = parseSubstrateAddress(SS58)!.accountId;
  const HOTKEY = `0x${"07".repeat(32)}` as Hex;

  function withSubtensorData(subtensorData: Hex) {
    const body = quoterBody();
    body.quote.preview.outputs[0] = { ...body.quote.preview.outputs[0]!, subtensorData } as never;
    return body;
  }

  it("opens in the V2 layout, with no delivery and the V2 ABI", async () => {
    const { sdk, origin } = setup(v2);
    const wallet = mockWalletClient();
    await sdk.open({ quote: await sdk.getQuote({ ...QUOTE, refundTo: REFUND_TO }), wallet: wallet as never });
    const { address, orderData } = sentOrder(wallet);
    expect(address).toBe(V2_SETTLER);
    const [d] = decodeAbiParameters(inputOrderDataV2Params, orderData);
    expect(d).toMatchObject({ refundTo: REFUND_TO, deliveryBeneficiary: `0x${"0".repeat(64)}`, deliveryEid: 0 });
    expect(encodeAbiParameters(inputOrderDataV2Params, [d])).toBe(orderData);
    expect(origin.client.simulateContract.mock.calls.some(([a]) => (a as { abi: unknown }).abi === intentsAbiV2)).toBe(true);
  });

  it("switches to the listed V2 settler once the Quoter names it", async () => {
    const MAINNET_V2: Address = "0x4D91988fedC92bf506d319f1A7b9B4Bc1a11E77D";
    const { sdk } = setup({ lookup: spender(MAINNET_V2), settler: MAINNET_V2, typehash: TYPEHASH_V2 });
    const wallet = mockWalletClient();
    await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: wallet as never });
    const { address, orderData } = sentOrder(wallet);
    expect(address).toBe(MAINNET_V2);
    expect(encodeAbiParameters(inputOrderDataV2Params, decodeAbiParameters(inputOrderDataV2Params, orderData))).toBe(orderData);
  });

  describe("on a client that looked V1 up before the cutover", () => {
    const V2: Address = KNOWN_SETTLERS[TYPEHASH_V2][1]![0]!;
    const V2_964: Address = KNOWN_SETTLERS[TYPEHASH_V2][964]![0]!;
    const V1_964: Address = KNOWN_SETTLERS[TYPEHASH_9737][964]![0]!;
    const warm = { lookup: ({ originChainId }: { originChainId: string }) => spender(originChainId === "964" ? V1_964 : NEW_SETTLER)() };
    const { user: _user, ...EXECUTE } = QUOTE;
    const spenders = (wallet: ReturnType<typeof mockWalletClient>) =>
      wallet.writeContract.mock.calls.map(([a]) => a as { functionName: string; args: unknown[] }).filter((a) => a.functionName === "approve").map((a) => a.args[0]);
    const readAt = (client: ReturnType<typeof mockPublicClient>["client"], fn: string) =>
      client.readContract.mock.calls.map(([a]) => a as { functionName: string; address: Address }).filter((a) => a.functionName === fn).at(-1)!.address;

    it("approves only the V2 settler the quote names", async () => {
      const { sdk, origin } = setup({ ...warm, quoted: V2, settler: V2, allowance: 0n });
      const wallet = mockWalletClient();
      // Once approved, `open` finds the allowance in place.
      wallet.writeContract.mockImplementation(async () => { origin.state.allowance = 10n ** 12n; return `0x${"11".repeat(32)}` as Hex; });
      await sdk.execute({ ...EXECUTE, wallet: wallet as never });
      expect(spenders(wallet)).toEqual([V2]);
      expect(sentOrder(wallet).address).toBe(V2);
    });

    it("tracks the order on the V2 pair it was opened on, also after a reload", async () => {
      const { sdk, origin, dest } = setup({ ...warm, quoted: V2, settler: V2, destinationSettler: V2_964 });
      const { order } = await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: mockWalletClient() as never });
      for (const o of [order, sdk.getOrder(JSON.parse(JSON.stringify(order)))]) {
        await o.getStatus();
        expect(readAt(origin.client, "orderStatus")).toBe(V2);
        expect(readAt(dest.client, "fillRecords")).toBe(V2_964);
      }
    });
  });

  describe("a reference saved before 1.7.0, which names no settlers", () => {
    const settlers = (t: typeof TYPEHASH_9737 | typeof TYPEHASH_V2) => ({ 1: KNOWN_SETTLERS[t][1]![0]!, 964: KNOWN_SETTLERS[t][964]![0]! });
    const V1 = settlers(TYPEHASH_9737);
    const V2 = settlers(TYPEHASH_V2);
    const FILLED = `0x${"cd".repeat(32)}` as Hex;
    const ZERO = `0x${"0".repeat(64)}` as Hex;

    /** An order that exists only on `on`, for a client whose lookup names `live`. */
    function tracked(from: 1 | 964, on: typeof V1, live: { 1?: Address; 964?: Address }, opts: { status?: number; filled?: boolean } = {}) {
      const to = from === 1 ? 964 : 1;
      const { sdk, origin, dest } = setup({ lookup: ({ originChainId }) => spender(live[Number(originChainId) as 1 | 964])() });
      for (const [id, { client }] of [[1, origin], [964, dest]] as const) {
        client.readContract.mockImplementation((async ({ functionName, address }: { functionName: string; address: Address }) => {
          if (functionName === "orderStatus") return id === from && address === on[from] ? (opts.status ?? 1) : 0;
          return id === to && address === on[to] && opts.filled ? FILLED : ZERO;
        }) as never);
      }
      const ref = { orderId: `0x${"ab".repeat(32)}` as Hex, originChainId: from, destinationChainId: to, fillDeadline: NOW + 300 };
      return { sdk, ref, reads: () => [origin, dest].flatMap(({ client }) => client.readContract.mock.calls).length };
    }

    it.each([1, 964] as const)("finds a V1 order opened on chain %i after the cutover", async (from) => {
      const filled = tracked(from, V1, V2, { filled: true });
      expect((await filled.sdk.getOrder(filled.ref).getStatus()).state).toBe("filled");
      const refunded = tracked(from, V1, V2, { status: 3 });
      expect((await refunded.sdk.getOrder(refunded.ref).getStatus()).state).toBe("refunded");
      const open = tracked(from, V1, V2);
      expect((await open.sdk.getOrder(open.ref).getStatus()).state).toBe("open");
    });

    it("sees the fill when the chains were looked up on different sides of the cutover", async () => {
      const { sdk, ref } = tracked(1, V1, { 1: V1[1], 964: V2[964] }, { filled: true });
      expect((await sdk.getOrder(ref).getStatus()).state).toBe("filled");
    });

    it("finds a V2 order after a rollback to V1", async () => {
      const { sdk, ref } = tracked(1, V2, V1, { filled: true });
      expect((await sdk.getOrder(ref).getStatus()).state).toBe("filled");
    });

    it("finds the destination from the origin settler when only that is named", async () => {
      const { sdk, ref } = tracked(964, V1, V2, { filled: true });
      expect((await sdk.getOrder({ ...ref, originSettler: V1[964] }).getStatus()).state).toBe("filled");
    });

    it("searches once per order", async () => {
      const { sdk, ref, reads } = tracked(1, V1, V2);
      const order = sdk.getOrder(ref);
      await order.getStatus();
      const before = reads();
      await order.getStatus();
      expect(reads() - before).toBe(2);
    });

    it("still reports an order no settler knows", async () => {
      const { sdk, ref } = tracked(1, V1, V2, { status: 0 });
      await expect(sdk.getOrder(ref).getStatus()).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
    });
  });

  it("returns the order on the settler it opened on when the receipt also holds another settler's", async () => {
    const V2 = KNOWN_SETTLERS[TYPEHASH_V2][1]![0]!;
    const { sdk, origin } = setup({ quoted: NEW_SETTLER });
    const log = (address: Address) => openLog({ fillDeadline: NOW + 300, destinationChainId: 964, address });
    origin.state.logs = [log(V2), log(NEW_SETTLER)];
    const { order } = await sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: mockWalletClient() as never });
    expect(order.originSettler).toBe(NEW_SETTLER);
  });

  it("approves the settler the newest quote names, not the one looked up before the cutover or an older quote's", async () => {
    const V2 = KNOWN_SETTLERS[TYPEHASH_V2][1]![0]!;
    const { sdk } = setup({ lookup: spender(NEW_SETTLER), quoted: V2, settler: V2, allowance: 0n });
    const wallet = mockWalletClient();
    const quote = await sdk.getQuote(QUOTE);
    // An expired quote from before the cutover changes nothing.
    await expect(sdk.open({ quote: { ...quote, settler: NEW_SETTLER, validUntil: NOW - 1 }, wallet: wallet as never })).rejects.toMatchObject({ code: "QUOTE_EXPIRED" });
    await sdk.ensureApproval({ wallet: wallet as never, originChainId: 1, amount: "100" });
    const approvals = wallet.writeContract.mock.calls.map(([a]) => a as { functionName: string; args: unknown[] }).filter((a) => a.functionName === "approve");
    expect(approvals.map((a) => a.args[0])).toEqual([V2]);
  });

  it("approves the settler a quote names right after a failed lookup", async () => {
    const V2 = KNOWN_SETTLERS[TYPEHASH_V2][1]![0]!;
    const { sdk } = setup({ lookup: spender(undefined, 400), quoted: V2, allowance: 0n });
    const wallet = mockWalletClient();
    await sdk.getQuote(QUOTE);
    await sdk.ensureApproval({ wallet: wallet as never, originChainId: 1, amount: "100" });
    expect((wallet.writeContract.mock.calls[0]![0] as { args: unknown[] }).args[0]).toBe(V2);
  });

  it("tracks a fill on a destination settler set by hand", async () => {
    const custom: Address = "0x5555555555555555555555555555555555555555";
    const { sdk, dest } = setup({ chains: { 964: { intents: custom, orderTypehash: TYPEHASH_9737 } } });
    await sdk.getOrder({ orderId: `0x${"ab".repeat(32)}`, originChainId: 1, destinationChainId: 964, fillDeadline: NOW + 300 }).getStatus();
    expect(dest.client.readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: "fillRecords", address: custom }));
  });

  it("recovers a V1 order from its transaction after the cutover", async () => {
    const { sdk } = setup({ lookup: spender(KNOWN_SETTLERS[TYPEHASH_V2][1]![0]), settler: NEW_SETTLER });
    expect((await sdk.getOrderByTransaction(1, `0x${"11".repeat(32)}`)).originSettler).toBe(NEW_SETTLER);
  });

  it("refuses a wrong order type or `refundTo` before asking for an approval", async () => {
    const wallet = mockWalletClient();
    const wrong = setup({ typehash: TYPEHASH_V2, allowance: 0n });
    await expect(wrong.sdk.open({ quote: await wrong.sdk.getQuote(QUOTE), wallet: wallet as never })).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });
    const V2 = KNOWN_SETTLERS[TYPEHASH_V2][1]![0]!;
    const self = setup({ quoted: V2, allowance: 0n });
    const quote = await self.sdk.getQuote({ ...QUOTE, refundTo: V2 });
    await expect(self.sdk.open({ quote, wallet: wallet as never })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });

  it("explains a revert only V2 raises", async () => {
    const { sdk, origin } = setup(v2);
    const data = encodeErrorResult({ abi: intentsAbiV2, errorName: "FullSettler__SwapInputNotFullySpent" });
    origin.state.simulateError = new ContractFunctionRevertedError({ abi: intentsAbiV2, functionName: "open", data });
    await expect(sdk.open({ quote: await sdk.getQuote(QUOTE), wallet: mockWalletClient() as never })).rejects.toMatchObject({
      code: "CONTRACT_REVERT",
      errorName: "FullSettler__SwapInputNotFullySpent",
      message: expect.stringContaining("ran out of liquidity"),
    });
  });

  it("refuses root stake (SN0), which V2 reverts on, before asking for an approval", async () => {
    const alpha = encodeAbiParameters(subtensorDataParams, [
      { operationType: 1, netuid: 0, delegatorHotkey: HOTKEY, recipientColdkey: COLDKEY, amount: 5_000_000_000n },
    ]);
    const { sdk } = setup({ ...v2, quoteBody: withSubtensorData(alpha), allowance: 0n });
    const params = { ...QUOTE, outputToken: "SN0", recipient: SS58, alphaHotkey: HOTKEY };
    const wallet = mockWalletClient();
    await expect(sdk.open({ quote: await sdk.getQuote(params), wallet: wallet as never })).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });
    const { user: _user, ...executeParams } = params;
    await expect(sdk.execute({ ...executeParams, wallet: wallet as never })).rejects.toMatchObject({ code: "UNSUPPORTED_ROUTE" });
    expect(wallet.writeContract).not.toHaveBeenCalled();
  });

  it("refuses Quoter Subtensor data longer than one SubtensorData, which V2 reverts on", async () => {
    const padded = `${encodeTransferTao(COLDKEY, 1n)}${"00".repeat(32)}` as Hex;
    const { sdk } = setup({ ...v2, quoteBody: withSubtensorData(padded) });
    const quote = await sdk.getQuote({ ...QUOTE, recipient: SS58 });
    const wallet = mockWalletClient();
    await expect(sdk.open({ quote, wallet: wallet as never })).rejects.toMatchObject({ code: "QUOTER_ERROR" });
    expect(wallet.writeContract.mock.calls.some(([a]) => (a as { functionName: string }).functionName === "open")).toBe(false);
  });
});
