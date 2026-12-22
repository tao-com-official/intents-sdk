// Which swaps the form offers, and the form as the SDK's `QuoteParams`. No React, so the root test
// suite covers it.

import type { ChainConfig, QuoteParams } from "@tao.com/intents-sdk";
import { parseUnits } from "viem";
import type { Network } from "./networks";

/** Picker entry for subnet alpha; the netuid is its own field. */
export const ALPHA = "SN";

export interface SwapForm {
  /** Which connected wallet pays. */
  payer: "evm" | "substrate";
  originChainId: number;
  input: string;
  output: string;
  /** The subnet of whichever side is alpha (only one can be: it lives on one chain). */
  netuid: string;
  hotkey: string;
  amount: string;
  /** Blank: the connected wallet that fits the route. */
  recipient: string;
  refundTo: string;
  /** Blank: the SDK's own window, refreshed at `open`. */
  fillMinutes: string;
  minOutput: string;
  swapSlippageBps: string;
  slippageBps: string;
  partnerId: string;
}

const EMPTY_FORM: Omit<SwapForm, "originChainId" | "netuid"> = {
  payer: "evm",
  input: "USDC",
  output: "TAO",
  hotkey: "",
  amount: "",
  recipient: "",
  refundTo: "",
  fillMinutes: "",
  minOutput: "",
  swapSlippageBps: "",
  slippageBps: "",
  partnerId: "",
};

/** The form a network starts with: USDC on its EVM chain to native TAO. */
export const startForm = ({ chainIds, netuid }: Pick<Network, "chainIds" | "netuid">): SwapForm => ({ ...EMPTY_FORM, originChainId: chainIds[0], netuid });

export function inputsOf(chain: ChainConfig, payer: SwapForm["payer"]): string[] {
  const tokens = chain.tokens.filter((t) => t.input && (payer === "evm" || t.isNative)).map((t) => t.symbol);
  return chain.substrateRecipients ? [...tokens, ALPHA] : tokens;
}

export function outputsOf(chain: ChainConfig): string[] {
  const tokens = chain.tokens.map((t) => t.symbol);
  return chain.substrateRecipients ? [...tokens, ALPHA] : tokens;
}

/** The chains of a form. A network has two and the SDK refuses same-chain swaps, so the destination is the other one. */
export function chainsOf(form: SwapForm, chains: ChainConfig[]): { origin: ChainConfig; destination: ChainConfig } {
  const origin = chains.find((c) => c.id === form.originChainId);
  const destination = chains.find((c) => c.id !== form.originChainId);
  if (!origin || !destination) throw new Error(`No route from chain ${form.originChainId}`);
  return { origin, destination };
}

/** `form` with `change` applied, then whatever the change made impossible moved to something the route supports. */
export function changeForm(form: SwapForm, change: Partial<SwapForm>, chains: ChainConfig[]): SwapForm {
  const next = { ...form, ...change };
  const canPay = (c: ChainConfig) => next.payer === "evm" || Boolean(c.substrateEvmCall);
  if (!canPay(chainsOf(next, chains).origin)) next.originChainId = chains.find(canPay)?.id ?? next.originChainId;
  const { origin, destination } = chainsOf(next, chains);
  const inputs = inputsOf(origin, next.payer);
  const outputs = outputsOf(destination);
  if (!inputs.includes(next.input)) next.input = inputs[0] ?? "";
  if (!outputs.includes(next.output)) next.output = outputs[0] ?? "";
  return next;
}

const text = (value: string) => value.trim() || undefined;

/** Blank is `undefined`; anything that isn't a number becomes NaN, which the SDK refuses. */
export const optionalNumber = (value: string) => (value.trim() === "" ? undefined : Number(value));

/** Who gets the output when the field is blank; `undefined` leaves it to the SDK (the paying EVM wallet). */
export function defaultRecipient(form: SwapForm, evm?: string, coldkey?: string): string | undefined {
  if (form.output === ALPHA) return coldkey; // alpha is staked, so only a coldkey can own it
  return form.payer === "substrate" ? evm : undefined; // the coldkey's own EVM address has no key
}

export function toQuoteParams(
  form: SwapForm,
  chains: ChainConfig[],
  wallets: { evm?: `0x${string}`; coldkey?: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): QuoteParams {
  const { origin, destination } = chainsOf(form, chains);
  const payer = form.payer === "evm" ? wallets.evm : wallets.coldkey;
  if (!payer) throw new Error(`Connect the ${form.payer === "evm" ? "EVM" : "Substrate"} wallet that pays.`);
  const token = (symbol: string) => (symbol === ALPHA ? `SN${form.netuid.trim()}` : symbol);
  const minutes = optionalNumber(form.fillMinutes);
  const isAlpha = form.input === ALPHA || form.output === ALPHA;
  return {
    originChainId: origin.id,
    destinationChainId: destination.id,
    inputToken: token(form.input),
    outputToken: token(form.output),
    amount: form.amount.trim(),
    ...(form.payer === "evm" ? { user: wallets.evm } : { substrateAccount: wallets.coldkey }),
    recipient: text(form.recipient) ?? defaultRecipient(form, wallets.evm, wallets.coldkey),
    refundTo: text(form.refundTo) as `0x${string}` | undefined,
    // The SDK refuses a hotkey on a route without alpha.
    alphaHotkey: isAlpha ? text(form.hotkey) : undefined,
    fillDeadline: minutes === undefined ? undefined : nowSeconds + Math.round(minutes * 60),
  };
}

/** `parseUnits`, which would round extra decimals and take a negative number, for amounts typed by hand. */
function parseAmount(value: string, decimals: number, what: string): bigint {
  const match = /^\d+(?:\.(\d+))?$/.exec(value.trim());
  if (match === null) throw new Error(`${what} is not an amount: "${value}"`);
  const fraction = match[1] ?? "";
  if (fraction.length > decimals) throw new Error(`${what} has more than ${decimals} decimals`);
  return parseUnits(value.trim(), decimals);
}

/** What `open` and `execute` take besides the quote. The minimum is in the output's own units: 9 decimals for alpha. */
export function toSendOptions(form: SwapForm, chains: ChainConfig[]) {
  const { destination } = chainsOf(form, chains);
  const decimals = form.output === ALPHA ? 9 : destination.tokens.find((t) => t.symbol === form.output)?.decimals;
  if (decimals === undefined) throw new Error(`${destination.name} has no ${form.output}`);
  return {
    minOutputAmount: form.minOutput.trim() === "" ? undefined : parseAmount(form.minOutput, decimals, "Minimum output"),
    swapSlippageBps: optionalNumber(form.swapSlippageBps),
    partnerId: text(form.partnerId),
  };
}

/** A wst balance in token wei: wstTAO and wstAlpha are 18-decimal tokens, unlike the alpha they hold. */
export const toWstAmount = (value: string) => parseAmount(value, 18, "Amount");
