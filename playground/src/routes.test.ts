import { describe, expect, it } from "vitest";
import { DEFAULT_CHAINS, TaoIntents, TYPEHASH_V2, type ChainConfig } from "../../src";
import { assertGenesis, EMPTY_SETTINGS, NETWORKS, storageKey, toSettings } from "./networks";
import { ALPHA, changeForm, inputsOf, outputsOf, startForm, toQuoteParams, toSendOptions, toWstAmount } from "./routes";

const chains = Object.values(DEFAULT_CHAINS);
const EMPTY_FORM = startForm(NETWORKS.mainnet);
const evm = "0x1111111111111111111111111111111111111111" as const;
const coldkey = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY";
const wallets = { evm, coldkey };

describe("playground routes", () => {
  it("offers every input and output of each chain", () => {
    const [ethereum, subtensor] = [DEFAULT_CHAINS[1]!, DEFAULT_CHAINS[964]!];
    expect(inputsOf(ethereum, "evm")).toEqual(["USDC", "ETH"]);
    expect(inputsOf(subtensor, "evm")).toEqual(["USDC", "wTAO", "TAO", ALPHA]);
    expect(inputsOf(subtensor, "substrate")).toEqual(["TAO", ALPHA]);
    expect(outputsOf(ethereum)).toEqual(["USDC", "ETH"]);
    expect(outputsOf(subtensor)).toEqual(["USDC", "wTAO", "TAO", ALPHA]);
  });

  it("moves a Substrate payer to a route it can open", () => {
    expect(changeForm(EMPTY_FORM, { payer: "substrate" }, chains)).toMatchObject({ originChainId: 964, input: "TAO", output: "USDC" });
  });

  it("pays from the chosen wallet only, and never defaults a recipient without a key", () => {
    const form = changeForm({ ...EMPTY_FORM, amount: "1" }, { payer: "substrate" }, chains);
    expect(toQuoteParams(form, chains, wallets)).toMatchObject({ substrateAccount: coldkey, recipient: evm });
    expect(toQuoteParams(form, chains, wallets)).not.toHaveProperty("user");
    expect(toQuoteParams(form, chains, { coldkey }).recipient).toBeUndefined(); // the SDK then refuses
    expect(() => toQuoteParams(form, chains, { evm })).toThrow(/Substrate wallet/);
  });

  it("delivers alpha to the coldkey, and sends a hotkey only with alpha", () => {
    const form = { ...EMPTY_FORM, amount: "1", hotkey: coldkey };
    expect(toQuoteParams({ ...form, output: ALPHA }, chains, wallets)).toMatchObject({ outputToken: "SN64", recipient: coldkey, alphaHotkey: coldkey });
    expect(toQuoteParams(form, chains, wallets).alphaHotkey).toBeUndefined();
  });

  it("pins the fill deadline only when asked", () => {
    const form = { ...EMPTY_FORM, amount: "1" };
    expect(toQuoteParams(form, chains, wallets).fillDeadline).toBeUndefined();
    expect(toQuoteParams({ ...form, fillMinutes: "10" }, chains, wallets, 1_000).fillDeadline).toBe(1_600);
  });

  it("reads the minimum output in the output token's own decimals", () => {
    const min = (form: Partial<typeof EMPTY_FORM>) => toSendOptions({ ...EMPTY_FORM, minOutput: "1", ...form }, chains).minOutputAmount;
    expect(min({ output: "USDC" })).toBe(1_000_000n);
    expect(min({ originChainId: 964, input: "TAO", output: "USDC" })).toBe(1_000_000n);
    expect(min({ originChainId: 964, input: "TAO", output: "ETH" })).toBe(10n ** 18n);
    expect(min({ output: "TAO" })).toBe(10n ** 18n);
    expect(min({ output: "wTAO" })).toBe(10n ** 18n);
    expect(min({ output: ALPHA })).toBe(10n ** 9n);
    expect(min({ minOutput: "" })).toBeUndefined();
  });

  it("reads a wst amount as 18-decimal token wei", () => {
    expect(toWstAmount("1")).toBe(10n ** 18n);
    expect(toWstAmount("0.000000001")).toBe(10n ** 9n);
  });

  it("refuses amounts that would weaken a guard instead of rounding them", () => {
    for (const bad of ["", "-1", "1e3", "1,5", "abc"]) expect(() => toWstAmount(bad)).toThrow(/not an amount/);
    expect(() => toSendOptions({ ...EMPTY_FORM, output: "USDC", minOutput: "1.0000001" }, chains)).toThrow(/more than 6 decimals/);
  });

  it("configures testnet to offer what mainnet does, on its own chains and settlers", () => {
    const { chains: overrides, chainIds } = NETWORKS.testnet;
    const testnet = new TaoIntents({ chains: overrides }).getChains().filter((c) => chainIds.includes(c.id));
    expect(testnet.map((c) => c.id)).toEqual([945, 11155111]);
    expect(testnet.every((c) => c.orderTypehash === TYPEHASH_V2)).toBe(true);
    const [subtensor, sepolia] = testnet as [ChainConfig, ChainConfig];
    expect(inputsOf(sepolia, "evm")).toEqual(inputsOf(DEFAULT_CHAINS[1]!, "evm"));
    expect(outputsOf(subtensor)).toEqual(outputsOf(DEFAULT_CHAINS[964]!));
    expect(inputsOf(subtensor, "substrate")).toEqual(["TAO", ALPHA]);
    const mainnet = JSON.stringify(DEFAULT_CHAINS).toLowerCase();
    for (const chain of testnet) {
      expect(mainnet).not.toContain(chain.intents.toLowerCase());
      expect(mainnet).not.toContain(chain.usdc.toLowerCase());
    }
  });

  it("keeps testnet storage apart and mainnet's as it was before testnet", () => {
    expect(storageKey("orders", NETWORKS.mainnet)).toBe("orders");
    expect(storageKey("orders", NETWORKS.testnet)).toBe("orders.testnet");
    expect(toSettings({ ethereumRpc: "https://old" })).toEqual({ ...EMPTY_SETTINGS, evmRpc: "https://old" });
    expect(toSettings({ ethereumRpc: "https://old", evmRpc: "" })).toEqual(EMPTY_SETTINGS);
  });

  it("refuses a Substrate RPC of another network", () => {
    const { substrateRpc: url, genesis } = NETWORKS.testnet;
    expect(() => assertGenesis({ url, genesis }, genesis)).not.toThrow();
    expect(() => assertGenesis({ url, genesis }, NETWORKS.mainnet.genesis)).toThrow("not the selected network");
  });
});
