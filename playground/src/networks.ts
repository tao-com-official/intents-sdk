// The networks the page can run on. Mainnet is the SDK's own configuration; testnet is supplied through the SDK's
// `chains` option, so it lives here and needs nothing from the SDK.

import type { ChainOverrides } from "@tao.com/intents-sdk";
import { TYPEHASH_V2 } from "../../src/abi"; // relative, not the package name: the root test suite has no alias
import { ETHEREUM, NATIVE_TOKEN_ADDRESS, SUBTENSOR_EVM } from "../../src/config";

export interface Network {
  label: string;
  testnet: boolean;
  /** The two chains swaps go between: the EVM one, then Subtensor EVM. */
  chainIds: readonly [evm: number, subtensor: number];
  /** Blank: the SDK's default. */
  quoterUrl: string;
  /** WebSocket RPC for the Substrate wallet and stake reads. */
  substrateRpc: string;
  /** Genesis hash of the Subtensor chain, which a Substrate signature is made for. */
  genesis: string;
  /** A subnet that quotes, to start the form with. */
  netuid: string;
  chains?: Record<number, ChainOverrides>;
}

const SEPOLIA = 11155111;
const SUBTENSOR_TESTNET_EVM = 945;
const TESTNET_USDC = "0x699984F95B8dAEfC6467d5EFFE356427d7D46C39";
const TESTNET_WTAO = "0x46ca12c03f61336aa9c45BE7d4299E7456b07E79";
const SEPOLIA_USDC = "0xeda965B20027E55dD94AA0b77a3186C763e22A8B";

// Addresses from tao-intents-smart-contracts `registry/chains/{11155111,945}.json`.
// `intents` pins `fullSettlerV2`, the only one the dev solver fills from. The dev Quoter still names the V1 settlers in
// `approvalSpender`; the SDK ignores that for a pinned chain.
// Pinned by hand: a testnet redeploy means updating the settler and USDC addresses.
const TESTNET_CHAINS: Record<number, ChainOverrides> = {
  [SEPOLIA]: {
    name: "Sepolia",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    explorerUrl: "https://sepolia.etherscan.io",
    intents: "0x029BDF7c6F45059904c94bbe56Ef1fEC3A9eB5C9",
    orderTypehash: TYPEHASH_V2,
    usdc: SEPOLIA_USDC,
    uniswap: {
      quoterV2: "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3",
      wrappedNative: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
      defaultFee: 10_000,
    },
    tokens: [
      { symbol: "USDC", name: "Test USDC", address: SEPOLIA_USDC, decimals: 6, input: true },
      { symbol: "ETH", name: "Ether", address: NATIVE_TOKEN_ADDRESS, decimals: 18, isNative: true, input: true },
    ],
  },
  [SUBTENSOR_TESTNET_EVM]: {
    name: "Subtensor EVM testnet",
    nativeCurrency: { name: "TAO", symbol: "TAO", decimals: 18 },
    rpcUrl: "https://testnet.prod.tao.com",
    explorerUrl: "https://testnet.taostats.io",
    intents: "0xf167627E1533E05791d639b9dEDbC59e9C8E1ea3",
    orderTypehash: TYPEHASH_V2,
    usdc: TESTNET_USDC,
    substrateRecipients: true,
    substrateEvmCall: true,
    // TAO.com's testnet validator, as in orders-sdk.
    defaultAlphaHotkey: "5HDmsjdFG53WG7WHjnS1HW6Eymz1BR6zgAhxXHMERFczeaAt",
    uniswap: { quoterV2: "0x497C6ed804139608dD2F3FD75469063d822ee30e", wrappedNative: TESTNET_WTAO, defaultFee: 3_000 },
    wstTao: "0xdE232C237b1b921b5fD11DffdA76a197CA37a6Fd",
    wstAlphaRegistry: "0xCCd556d05E536976B234bAD879bf919586fA842E",
    tokens: [
      { symbol: "USDC", name: "Test USDC", address: TESTNET_USDC, decimals: 6, input: true },
      { symbol: "wTAO", name: "Wrapped TAO", address: TESTNET_WTAO, decimals: 18, input: true },
      { symbol: "TAO", name: "TAO", address: NATIVE_TOKEN_ADDRESS, decimals: 18, isNative: true, input: true },
    ],
  },
};

export type NetworkId = "testnet" | "mainnet";

export const NETWORKS: Record<NetworkId, Network> = {
  testnet: {
    label: "Testnet: Sepolia ↔ Subtensor testnet",
    testnet: true,
    chainIds: [SEPOLIA, SUBTENSOR_TESTNET_EVM],
    // Through this page's server (vite.config.ts): the dev Quoter allows no other browser origin.
    quoterUrl: "/quoter/testnet/api/v1/intents/quotes",
    substrateRpc: "wss://testnet.prod.tao.com",
    genesis: "0x8f9cf856bf558a14440e75569c9e58594757048d7b3a84b5d25f6bd978263105",
    netuid: "288",
    chains: TESTNET_CHAINS,
  },
  mainnet: {
    label: "Mainnet: Ethereum ↔ Subtensor",
    testnet: false,
    chainIds: [ETHEREUM, SUBTENSOR_EVM],
    quoterUrl: "",
    substrateRpc: "wss://lite.prod.tao.com",
    genesis: "0x2f0555cc76fc2840a25a6ea3b9637146806f1f44b090c175ffde2a7e5ab36c03",
    netuid: "64",
  },
};

/** localStorage key of a network. Mainnet keeps the bare key it had before testnet was added. */
export const storageKey = (key: string, network: Pick<Network, "testnet">) => (network.testnet ? `${key}.testnet` : key);

export interface Settings {
  evmRpc: string;
  subtensorRpc: string;
  substrateRpc: string;
  quoterUrl: string;
}
export const EMPTY_SETTINGS: Settings = { evmRpc: "", subtensorRpc: "", substrateRpc: "", quoterUrl: "" };

/** Saved settings over the blank ones. `evmRpc` was saved as `ethereumRpc` before testnet was added. */
export function toSettings({ ethereumRpc, ...saved }: Partial<Settings> & { ethereumRpc?: string }): Settings {
  return { ...EMPTY_SETTINGS, ...(ethereumRpc !== undefined ? { evmRpc: ethereumRpc } : {}), ...saved };
}

/** A Substrate RPC and the genesis hash of the chain it must serve. */
export interface SubstrateRpc {
  url: string;
  genesis: string;
}

/** The RPC is typed on the page and its genesis hash goes into what the wallet signs, so another chain's is refused. */
export function assertGenesis({ url, genesis }: SubstrateRpc, found: string): void {
  if (found !== genesis) throw new Error(`${url} is not the selected network's Substrate RPC: its genesis hash is ${found}`);
}
