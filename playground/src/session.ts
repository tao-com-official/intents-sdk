// What the tabs share: the SDK client and the connected wallets.

import type { ChainConfig, SubstrateSigner, TaoIntents } from "@tao.com/intents-sdk";
import type { EvmWallet, SubstrateWallet } from "./wallets";

export interface Session {
  intents: TaoIntents;
  chains: ChainConfig[];
  substrateRpc: string;
  evm?: EvmWallet;
  substrate?: SubstrateWallet;
}

export function evmOf({ evm }: Session): EvmWallet {
  if (evm === undefined) throw new Error("Connect the EVM wallet first.");
  return evm;
}

export async function substrateSignerOf({ substrate, substrateRpc }: Session): Promise<SubstrateSigner> {
  if (substrate === undefined) throw new Error("Connect the Substrate wallet first.");
  return substrate.signer(substrateRpc);
}

/** The chain a Substrate account can open orders on: Subtensor EVM. */
export function subtensorOf(chains: ChainConfig[]): ChainConfig {
  const chain = chains.find((c) => c.substrateEvmCall);
  if (chain === undefined) throw new Error("The SDK has no chain a Substrate account can use.");
  return chain;
}
