import { DEFAULT_QUOTER_URL, TaoIntents, type Order, type OrderRef } from "@tao.com/intents-sdk";
import { StrictMode, useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import type { Stake } from "./balances";
import { Balances } from "./balances-card";
import { NETWORKS, type Network, type NetworkId } from "./networks";
import { Orders } from "./orders-card";
import { RecoverCard } from "./recover-card";
import { RedeemCard } from "./redeem-card";
import { ALPHA, changeForm, startForm, type SwapForm } from "./routes";
import { subtensorOf, type Session } from "./session";
import { SwapCard } from "./swap-card";
import { errorText, Json, load, save, Select, Text } from "./ui";
import { EvmCard, SubstrateCard } from "./wallet-cards";
import type { EvmWallet, SubstrateWallet } from "./wallets";

// ---- settings --------------------------------------------------------------

interface Settings {
  evmRpc: string;
  subtensorRpc: string;
  substrateRpc: string;
  quoterUrl: string;
}
const EMPTY_SETTINGS: Settings = { evmRpc: "", subtensorRpc: "", substrateRpc: "", quoterUrl: "" };

/** Blank fields keep the network's default. */
function SettingsCard({ network, settings, onSave }: { network: Network; settings: Settings; onSave: (settings: Settings) => void }) {
  const [draft, setDraft] = useState(settings);
  const field = (key: keyof Settings) => ({ value: draft[key], set: (v: string) => setDraft({ ...draft, [key]: v }) });
  return (
    <details className="card">
      <summary>Settings: RPCs and Quoter</summary>
      <div className="row">
        <Text label="EVM chain RPC" placeholder="default (rate limited)" {...field("evmRpc")} />
        <Text label="Subtensor EVM RPC" placeholder="default" {...field("subtensorRpc")} />
        <Text label="Substrate RPC (WebSocket)" placeholder={network.substrateRpc} {...field("substrateRpc")} />
        <Text label="Quoter URL" placeholder={network.quoterUrl || DEFAULT_QUOTER_URL} {...field("quoterUrl")} />
        <button onClick={() => onSave(draft)}>Apply</button>
      </div>
    </details>
  );
}

// ---- Quoter log ------------------------------------------------------------

interface LogEntry {
  id: number;
  at: string;
  status: number | string;
  request?: unknown;
  response?: unknown;
}
let logId = 0;

/** A fetch for the SDK that records each Quoter call. */
function loggedFetch(push: (entry: LogEntry) => void): typeof fetch {
  const parse = (text: unknown) => {
    try {
      return JSON.parse(String(text)) as unknown;
    } catch {
      return text;
    }
  };
  return async (input, init) => {
    const entry = { id: ++logId, at: new Date().toLocaleTimeString(), request: parse(init?.body) };
    try {
      const response = await fetch(input, init);
      push({ ...entry, status: response.status, response: parse(await response.clone().text()) });
      return response;
    } catch (e) {
      push({ ...entry, status: "failed", response: errorText(e) });
      throw e;
    }
  };
}

// ---- app -------------------------------------------------------------------

const TABS = { swap: "Swap", redeem: "Redeem wst", recover: "Recover" } as const;

function QuoterLog({ log }: { log: LogEntry[] }) {
  return (
    <section className="card log">
      <h3>Quoter requests</h3>
      {log.map((e) => (
        <details key={e.id}>
          <summary>
            <span className="muted">{e.at}</span> POST quote <span className={`code c${String(e.status)[0]}`}>{e.status}</span>
          </summary>
          <h5>request</h5>
          <Json value={e.request} />
          <h5>response</h5>
          <Json value={e.response} />
        </details>
      ))}
    </section>
  );
}

/** One client per settings: each new one asks the Quoter which contract every chain runs. */
function buildClient(network: Network, settings: Settings, onLog: (entry: LogEntry) => void): Pick<Session, "intents" | "chains"> & { invalid?: string } {
  const build = (s: Settings) => {
    const quoterUrl = s.quoterUrl.trim() || network.quoterUrl;
    const [evm, subtensor] = network.chainIds;
    const intents = new TaoIntents({
      fetch: loggedFetch(onLog),
      ...(network.chains !== undefined ? { chains: network.chains } : {}),
      ...(quoterUrl !== "" ? { quoterUrl } : {}),
      rpcUrls: Object.fromEntries(Object.entries({ [evm]: s.evmRpc.trim(), [subtensor]: s.subtensorRpc.trim() }).filter(([, url]) => url !== "")),
    });
    // The SDK keeps its mainnet chains next to the ones it is given.
    return { intents, chains: intents.getChains().filter((c) => network.chainIds.includes(c.id)) };
  };
  try {
    return build(settings);
  } catch (e) {
    return { ...build(EMPTY_SETTINGS), invalid: errorText(e) };
  }
}

/** localStorage key of a network. Mainnet keeps the bare key it had before testnet was added. */
const storageKey = (key: string, network: Network) => (network.testnet ? `${key}.testnet` : key);

function useClient(network: Network) {
  const [settings, setSettings] = useState<Settings>(() => ({ ...EMPTY_SETTINGS, ...load<Partial<Settings>>(storageKey("settings", network), {}) }));
  const [log, setLog] = useState<LogEntry[]>([]);
  const client = useMemo(() => buildClient(network, settings, (entry) => setLog((all) => [entry, ...all].slice(0, 100))), [network, settings]);
  const apply = (next: Settings) => {
    save(storageKey("settings", network), next);
    setSettings(next);
  };
  return { ...client, settings, apply, log };
}

/** The saved orders, and a counter that rises whenever balances may have moved. */
function useOrders(network: Network) {
  const key = storageKey("orders", network);
  const [refs, setRefs] = useState<OrderRef[]>(() => load<OrderRef[]>(key, []));
  useEffect(() => save(key, refs), [key, refs]);
  const [refresh, setRefresh] = useState(0);
  const changed = () => setRefresh((n) => n + 1);
  const add = (order: Order) => {
    setRefs((all) => [order.toJSON(), ...all.filter((r) => r.orderId !== order.orderId)]);
    changed();
  };
  const remove = (id: string) => setRefs((all) => all.filter((r) => r.orderId !== id));
  return { refs, add, remove, refresh, changed };
}

type Tab = keyof typeof TABS;

function Tabs({ tab, setTab, panels }: { tab: Tab; setTab: (tab: Tab) => void; panels: Record<Tab, ReactNode> }) {
  const ids = Object.keys(TABS) as Tab[];
  return (
    <section className="card">
      <nav className="tabs">
        {ids.map((id) => (
          <button key={id} className={id === tab ? "active" : ""} aria-pressed={id === tab} onClick={() => setTab(id)}>
            {TABS[id]}
          </button>
        ))}
      </nav>
      {/* Hidden, not unmounted: leaving a tab must not lose a running swap's progress. */}
      {ids.map((id) => (
        <div key={id} hidden={id !== tab}>
          {panels[id]}
        </div>
      ))}
    </section>
  );
}

/** Switching remounts the page, so nothing of one network (wallets, quotes, running swaps) reaches the other. */
function Root() {
  const [id, setId] = useState<NetworkId>(() => (load<string>("network", "testnet") === "mainnet" ? "mainnet" : "testnet"));
  const network = NETWORKS[id];
  const choose = (next: string) => {
    save("network", next);
    setId(next as NetworkId);
  };
  return (
    <>
      <header>
        <h1>Intents SDK Playground</h1>
        <Select label="Network (switching disconnects)" value={id} set={choose} options={Object.entries(NETWORKS).map(([key, n]) => [key, n.label])} />
      </header>
      {!network.testnet && <p className="banner">Mainnet: every swap here moves real funds.</p>}
      <App key={id} network={network} />
    </>
  );
}

function App({ network }: { network: Network }) {
  const { intents, chains, invalid, settings, apply, log } = useClient(network);
  const [evm, setEvm] = useState<EvmWallet>();
  const [substrate, setSubstrate] = useState<SubstrateWallet>();
  const [form, setForm] = useState<SwapForm>(() => startForm(network));
  const [tab, setTab] = useState<Tab>("swap");
  const { refs, add, remove, refresh, changed } = useOrders(network);
  const url = settings.substrateRpc.trim() || network.substrateRpc;
  const rpc = useMemo(() => ({ url, genesis: network.genesis }), [url, network]);
  const session: Session = { intents, chains, network, substrateRpc: rpc, evm, substrate };
  const payWithStake = (payer: SwapForm["payer"], { netuid, hotkey, amount }: Stake) => {
    setTab("swap");
    setForm(changeForm(form, { payer, originChainId: subtensorOf(chains).id, input: ALPHA, netuid: String(netuid), hotkey, amount }, chains));
  };
  const panels = {
    swap: <SwapCard session={session} form={form} setForm={setForm} onOrder={add} />,
    redeem: <RedeemCard session={session} onDone={changed} />,
    recover: <RecoverCard session={session} onDone={changed} />,
  };
  return (
    <>
      <main className="grid">
        <div className="stack">
          <EvmCard wallet={evm} onWallet={setEvm} />
          <SubstrateCard rpc={rpc} wallet={substrate} onWallet={setSubstrate} />
          <Tabs tab={tab} setTab={setTab} panels={panels} />
        </div>
        <div className="stack">
          <Balances chains={chains} rpc={rpc} evm={evm?.address} coldkey={substrate?.address} refresh={refresh} onStake={payWithStake} />
          <Orders session={session} refs={refs} add={add} remove={remove} onSettled={changed} />
          <SettingsCard network={network} settings={settings} onSave={apply} />
          {invalid !== undefined && <pre className="error">Settings not applied: {invalid}</pre>}
        </div>
      </main>
      <QuoterLog log={log} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
