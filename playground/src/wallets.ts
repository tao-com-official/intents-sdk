// Wallets for the playground, both kinds at once: any EIP-1193 browser wallet, and a Substrate account from a
// Polkadot-compatible extension (our own injects as `tao-com`) or a mnemonic held in memory.

import { ApiPromise, Keyring, WsProvider } from "@polkadot/api";
import { polkadotSigner, type Eip1193Provider, type SubstrateSigner } from "@tao.com/intents-sdk";
import { getAddress, type Address } from "viem";

import { assertGenesis, type SubstrateRpc } from "./networks";

// ---- EVM -------------------------------------------------------------------

export type EvmProvider = Eip1193Provider & {
  on?: (event: "accountsChanged", listener: (accounts: string[]) => void) => void;
  removeListener?: (event: "accountsChanged", listener: (accounts: string[]) => void) => void;
};

export interface EvmOption {
  id: string;
  name: string;
  provider: EvmProvider;
}

export interface EvmWallet {
  name: string;
  address: Address;
  provider: EvmProvider;
}

/** Calls `found` for each installed wallet (EIP-6963), now and as they load. Returns the unsubscribe. */
export function discoverEvm(found: (option: EvmOption) => void): () => void {
  const listener = (event: Event) => {
    const { info, provider } = (event as CustomEvent<{ info: { uuid: string; name: string }; provider: EvmProvider }>).detail;
    found({ id: info.uuid, name: info.name, provider });
  };
  window.addEventListener("eip6963:announceProvider", listener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  const legacy = (window as unknown as { ethereum?: EvmProvider }).ethereum;
  if (legacy) found({ id: "window.ethereum", name: "window.ethereum", provider: legacy });
  return () => window.removeEventListener("eip6963:announceProvider", listener);
}

export async function connectEvm({ name, provider }: EvmOption): Promise<EvmWallet> {
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
  if (accounts[0] === undefined) throw new Error(`${name} shared no account`);
  return { name, provider, address: getAddress(accounts[0]) };
}

// ---- Substrate -------------------------------------------------------------

async function connect(rpc: SubstrateRpc, provider: WsProvider): Promise<ApiPromise> {
  const api = await ApiPromise.create({ provider, noInitWarn: true, throwOnConnect: true });
  assertGenesis(rpc, api.genesisHash.toHex());
  return api;
}

// One connection per RPC and network for the page's lifetime.
const apis = new Map<string, Promise<ApiPromise>>();

export function chainApi(rpc: SubstrateRpc): Promise<ApiPromise> {
  const key = `${rpc.genesis} ${rpc.url}`;
  let api = apis.get(key);
  if (api === undefined) {
    const provider = new WsProvider(rpc.url);
    api = connect(rpc, provider);
    api.catch(() => {
      apis.delete(key);
      void provider.disconnect().catch(() => {});
    });
    apis.set(key, api);
  }
  return api;
}

export interface SubstrateWallet {
  name: string;
  address: string;
  signer: (rpc: SubstrateRpc) => Promise<SubstrateSigner>;
}

/** A BIP39 mnemonic, kept only in this closure: never stored, never logged. */
export async function seedWallet(phrase: string, rpc: SubstrateRpc): Promise<SubstrateWallet> {
  const words = phrase.trim().split(/\s+/);
  // The keyring would silently turn any other short text into an account of its own.
  if (![12, 15, 18, 21, 24].includes(words.length)) throw new Error("Not a BIP39 mnemonic: expected 12 to 24 words");
  await chainApi(rpc); // also loads the sr25519 wasm the keyring needs
  const pair = new Keyring({ type: "sr25519" }).createFromUri(words.join(" "));
  return {
    name: "mnemonic",
    address: pair.address,
    signer: async (used) => polkadotSigner({ api: await chainApi(used), account: pair }),
  };
}

interface InjectedAccount {
  address: string;
  name?: string;
  type?: string;
}

interface Injected {
  accounts: { get: () => Promise<InjectedAccount[]> };
  signer: unknown;
}

const injectedWeb3 = () =>
  (window as unknown as { injectedWeb3?: Record<string, { enable: (dapp: string) => Promise<Injected> }> }).injectedWeb3 ?? {};

/** Installed extensions by their `injectedWeb3` key: `tao-com`, `talisman`, `subwallet-js`, `polkadot-js`... */
export const installedExtensions = () => Object.keys(injectedWeb3());

export async function extensionWallets(name: string): Promise<SubstrateWallet[]> {
  const extension = injectedWeb3()[name];
  if (extension === undefined) throw new Error(`${name} is not installed`);
  const injected = await extension.enable("TAO Intents SDK Playground");
  const accounts = await injected.accounts.get();
  return accounts
    .filter((a) => !a.address.startsWith("0x")) // Talisman and SubWallet list their EVM accounts too
    .map((a) => ({
      name: a.name ?? name,
      address: a.address,
      signer: async (rpc) => polkadotSigner({ api: await chainApi(rpc), account: a.address, signer: injected.signer }),
    }));
}
