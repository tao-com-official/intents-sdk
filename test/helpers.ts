import { encodeAbiParameters, encodeEventTopics, getAbiItem, pad, zeroAddress, type Address, type Hex } from "viem";
import { vi } from "vitest";
import { intentsAbi, TYPEHASH_9737, type OrderTypehash } from "../src/abi";
import { KNOWN_SETTLERS } from "../src/deployments";

export const USER: Address = "0x1111111111111111111111111111111111111111";
export const ETH_INTENTS: Address = "0x1252456515616DE1cFF3bc0a15CCF3b85Bf9294B";
export const ORDER_ID: Hex = `0x${"ab".repeat(32)}`;
export const TYPEHASH: Hex = `0x${"cd".repeat(32)}`;
export const NOW = 1_800_000_000;

/** The `ONCHAIN_ORDER_DATA_TYPEHASH` a settler reports: its listed format, else `TYPEHASH_9737` (a hand-set settler). */
function typehashAt(address: string | undefined): OrderTypehash {
  const listed = (Object.keys(KNOWN_SETTLERS) as OrderTypehash[]).find((t) =>
    Object.values(KNOWN_SETTLERS[t]).flat().some((a) => a.toLowerCase() === address?.toLowerCase()),
  );
  return listed ?? TYPEHASH_9737;
}

export function quoterBody(outputAmount = "320584403022379535", validUntil = NOW + 60) {
  return {
    quote: {
      validUntil,
      preview: {
        inputs: [{ asset: "0x0001", amount: "100000000", userPaysUsd: "99.99" }],
        outputs: [{ asset: "0x0002", amount: outputAmount, userReceivesUsd: "98.03" }],
      },
    },
    fees: { totalUsd: "1.96", effectiveRateBps: 196 },
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A receipt log for `Open`, encoded exactly like the contract would emit it. */
export function openLog(opts: { fillDeadline: number; destinationChainId: number; address?: Address; destinationSettler?: Address }) {
  const item = getAbiItem({ abi: intentsAbi, name: "Open" });
  const topics = encodeEventTopics({ abi: intentsAbi, eventName: "Open", args: { orderId: ORDER_ID } });
  const resolved = {
    user: USER,
    originChainId: 1n,
    openDeadline: opts.fillDeadline,
    fillDeadline: opts.fillDeadline,
    orderId: ORDER_ID,
    maxSpent: [],
    minReceived: [],
    fillInstructions: [
      { destinationChainId: BigInt(opts.destinationChainId), destinationSettler: pad(opts.destinationSettler ?? zeroAddress), originData: "0x" as Hex },
    ],
  };
  const data = encodeAbiParameters(
    item.inputs.filter((i) => !("indexed" in i && i.indexed)),
    [resolved],
  );
  return {
    address: opts.address ?? ETH_INTENTS,
    topics,
    data,
    blockNumber: 1n,
    transactionHash: `0x${"11".repeat(32)}` as Hex,
    transactionIndex: 0,
    blockHash: `0x${"22".repeat(32)}` as Hex,
    logIndex: 0,
    removed: false,
  };
}

export const STAKING = "0x0000000000000000000000000000000000000805";
export const ALPHA_PRECOMPILE = "0x0000000000000000000000000000000000000808";
export const MIRROR_COLDKEY: Hex = `0x${"5e".repeat(32)}`;

export interface MockChainState {
  protocolFeeBps?: number;
  /** What `ONCHAIN_ORDER_DATA_TYPEHASH` returns; default `typehashAt` the settler read. */
  typehash?: Hex;
  balance?: bigint;
  allowance?: bigint;
  /** Native balance (`getBalance`). */
  nativeBalance?: bigint;
  /** Decimals returned for an ERC-20 `decimals()` read; `undefined` makes the read revert. */
  decimals?: number | null;
  /** What `getGasPrice` returns (wei). */
  gasPrice?: bigint;
  /** Alpha (rao) staked by the mirror coldkey; and what the settler may move. */
  stake?: bigint;
  stakeAllowance?: bigint;
  /** What `simSwapAlphaForTao` returns (TAO in rao). */
  simProceedsRao?: bigint;
  /** USDC out of QuoterV2 per fee tier; a tier missing from the map (or `"revert"`) reverts like an empty pool. */
  quoterOut?: Record<number, bigint | "revert">;
  /** Make a plain `approve(spender, amount)` simulation fail (USDT-style tokens). */
  approveSimulateFails?: boolean;
  fillRecord?: Hex;
  orderStatus?: number;
  simulateError?: unknown;
  /** Receipt waits never resolve (to test abort). */
  hangReceipt?: boolean;
  /** The wallet replaced the sent tx: the mined one has this hash. */
  replacement?: { reason: "repriced" | "cancelled" | "replaced"; hash: Hex; logs?: unknown[] };
  logs?: ReturnType<typeof openLog>[];
}

export function mockPublicClient(state: MockChainState = {}) {
  const s = { protocolFeeBps: 30, balance: 1_000_000_000n, allowance: 0n, nativeBalance: 10n ** 24n, gasPrice: 10_000_000_000n, decimals: 18 as number | null, stake: 10n ** 12n, stakeAllowance: 0n, simProceedsRao: 2_000_000_000n, quoterOut: {} as Record<number, bigint | "revert">, approveSimulateFails: false, fillRecord: `0x${"0".repeat(64)}` as Hex, orderStatus: 1, ...state };
  const client = {
    getBalance: vi.fn(async () => s.nativeBalance),
    getGasPrice: vi.fn(async () => s.gasPrice),
    readContract: vi.fn(async ({ functionName, address }: { functionName: string; address?: string }) => {
      switch (functionName) {
        case "protocolFeeBps": return s.protocolFeeBps;
        case "ONCHAIN_ORDER_DATA_TYPEHASH": return s.typehash ?? typehashAt(address);
        case "balanceOf": return s.balance;
        case "allowance": return address === STAKING ? s.stakeAllowance : s.allowance;
        case "decimals":
          if (s.decimals === null) throw new Error("execution reverted");
          return s.decimals;
        case "getStake": return s.stake;
        case "addressMapping": return MIRROR_COLDKEY;
        case "simSwapAlphaForTao": return s.simProceedsRao;
        case "fillRecords": return s.fillRecord;
        case "orderStatus": return s.orderStatus;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    }),
    simulateContract: vi.fn(async (args?: { functionName?: string; args?: unknown[] }) => {
      if (args?.functionName === "quoteExactInputSingle") {
        const fee = (args.args![0] as { fee: number }).fee;
        const out = s.quoterOut[fee];
        if (out === undefined || out === "revert") throw new Error("execution reverted: SPL");
        return { result: [out, 0n, 0, 0n] };
      }
      if (args?.functionName === "approve" && s.approveSimulateFails) throw new Error("execution reverted");
      if (s.simulateError) throw s.simulateError;
      return {};
    }),
    waitForTransactionReceipt: vi.fn(
      async ({ hash, onReplaced }: { hash: Hex; onReplaced?: (r: unknown) => void }) => {
        if (s.hangReceipt) return new Promise<never>(() => {});
        if (s.replacement) {
          onReplaced?.({ reason: s.replacement.reason, transaction: { hash: s.replacement.hash } });
          return { status: "success" as const, transactionHash: s.replacement.hash, logs: (s.replacement.logs ?? s.logs ?? []) as never[] };
        }
        return { status: "success" as const, transactionHash: hash, logs: s.logs ?? [] };
      },
    ),
    getTransactionReceipt: vi.fn(async ({ hash }: { hash: Hex }) => ({ status: "success" as const, transactionHash: hash, logs: s.logs ?? [] })),
  };
  return { client, state: s };
}

export function mockWalletClient(opts: { chainId?: number; account?: Address } = {}) {
  let chainId = opts.chainId ?? 1;
  const account = opts.account ?? USER;
  let n = 0;
  return {
    account: { address: account, type: "json-rpc" as const },
    getChainId: vi.fn(async () => chainId),
    switchChain: vi.fn(async ({ id }: { id: number }) => { chainId = id; }),
    addChain: vi.fn(async () => {}),
    requestAddresses: vi.fn(async () => [account]),
    writeContract: vi.fn(async (_args?: unknown) => `0x${(++n).toString(16).padStart(64, "0")}` as Hex),
  };
}
