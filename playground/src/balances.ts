// Read-only chain reads for the Balances card. Order data still comes only from the SDK.

import type { ChainConfig } from "@tao.com/intents-sdk";
import { createPublicClient, erc20Abi, formatUnits, http, type Address } from "viem";
import { readMirrorColdkey } from "../../src/alpha";
import { toViemChain } from "../../src/config";
import { encodeSs58 } from "../../src/substrate";
import type { SubstrateRpc } from "./networks";
import { chainApi } from "./wallets";

export interface Stake {
  hotkey: string;
  netuid: number;
  /** Alpha, formatted. */
  amount: string;
}

export interface TokenBalance {
  chain: string;
  symbol: string;
  amount: string;
}

const clientOf = (chain: ChainConfig) => createPublicClient({ chain: toViemChain(chain), transport: http() });

/** Every token the SDK lists (and wstTao) held by an EVM address, on every chain. A failed read shows as such. */
export async function tokenBalances(chains: ChainConfig[], owner: Address): Promise<TokenBalance[]> {
  const reads = chains.flatMap((chain) => {
    const client = clientOf(chain);
    const tokens = [
      ...chain.tokens,
      ...(chain.wstTao ? [{ symbol: "wstTAO", address: chain.wstTao, decimals: 18, isNative: false }] : []),
    ];
    return tokens.map(async (t): Promise<TokenBalance> => {
      const read = t.isNative
        ? client.getBalance({ address: owner })
        : client.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
      const amount = await read.then((v) => formatUnits(v, t.decimals), () => "read failed");
      return { chain: chain.name, symbol: t.symbol, amount };
    });
  });
  return Promise.all(reads);
}

async function stakesOf(rpc: SubstrateRpc, coldkey: string): Promise<Stake[]> {
  const api = await chainApi(rpc);
  const read = api.call.stakeInfoRuntimeApi?.getStakeInfoForColdkey;
  if (read === undefined) throw new Error(`${rpc.url} has no stake runtime API: use a Bittensor node.`);
  const list = (await read(coldkey)) as unknown as Iterable<{
    hotkey: { toString(): string };
    netuid: { toString(): string };
    stake: { toString(): string };
  }>;
  return [...list]
    .map((s) => ({ hotkey: s.hotkey.toString(), netuid: Number(s.netuid.toString()), rao: BigInt(s.stake.toString()) }))
    .filter((s) => s.rao > 0n)
    .sort((a, b) => a.netuid - b.netuid)
    .map(({ hotkey, netuid, rao }) => ({ hotkey, netuid, amount: formatUnits(rao, 9) }));
}

/**
 * The Substrate account an EVM address maps to and its stakes: what that address can pay alpha from, and for a
 * coldkey's own EVM address, where a reverted alpha order leaves the stake.
 */
export async function mirrorOf(chain: ChainConfig, rpc: SubstrateRpc, evm: Address): Promise<{ mirror: string; stakes: Stake[] }> {
  const mirror = encodeSs58(await readMirrorColdkey(clientOf(chain), evm));
  return { mirror, stakes: await stakesOf(rpc, mirror) };
}

export async function coldkeyBalances(rpc: SubstrateRpc, address: string): Promise<{ free: string; stakes: Stake[] }> {
  const api = await chainApi(rpc);
  // `system.account` is there on both networks, and `chainApi` lets no other chain through.
  const [account, stakes] = await Promise.all([api.query.system!.account!(address), stakesOf(rpc, address)]);
  const free = (account as unknown as { data: { free: { toString(): string } } }).data.free.toString();
  return { free: formatUnits(BigInt(free), 9), stakes };
}
