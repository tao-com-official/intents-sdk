import { describe, expect, it } from "vitest";
import { DEFAULT_CHAINS } from "../../src";
import { ALPHA, changeForm, EMPTY_FORM, inputsOf, outputsOf, toQuoteParams } from "./routes";

const chains = Object.values(DEFAULT_CHAINS);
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
});
