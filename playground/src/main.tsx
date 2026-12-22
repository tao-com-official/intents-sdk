import { DEFAULT_QUOTER_URL, ETHEREUM, SUBTENSOR_EVM, TaoIntents, type Order, type OrderRef } from "@tao.com/intents-sdk";
import { StrictMode, useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import type { Stake } from "./balances";
import { Balances } from "./balances-card";
import { Orders } from "./orders-card";
import { RecoverCard } from "./recover-card";
import { RedeemCard } from "./redeem-card";
import { ALPHA, changeForm, EMPTY_FORM, type SwapForm } from "./routes";
import { subtensorOf, type Session } from "./session";
import { SwapCard } from "./swap-card";
import { errorText, Json, load, save, Text } from "./ui";
import { EvmCard, SubstrateCard } from "./wallet-cards";
import type { EvmWallet, SubstrateWallet } from "./wallets";

// ---- settings --------------------------------------------------------------

interface Settings {
  ethereumRpc: string;
  subtensorRpc: string;
  substrateRpc: string;
  quoterUrl: string;
}
const DEFAULT_SETTINGS: Settings = { ethereumRpc: "", subtensorRpc: "", substrateRpc: "wss://lite.prod.tao.com", quoterUrl: "" };

function SettingsCard({ settings, onSave }: { settings: Settings; onSave: (settings: Settings) => void }) {
  const [draft, setDraft] = useState(settings);
  const field = (key: keyof Settings) => ({ value: draft[key], set: (v: string) => setDraft({ ...draft, [key]: v }) });
  return (
    <details className="card">
      <summary>Settings: RPCs and Quoter</summary>
      <div className="row">
        <Text label="Ethereum RPC" placeholder="SDK default (rate limited)" {...field("ethereumRpc")} />
        <Text label="Subtensor EVM RPC" placeholder="SDK default" {...field("subtensorRpc")} />
        <Text label="Substrate RPC (WebSocket)" {...field("substrateRpc")} />
        <Text label="Quoter URL" placeholder={DEFAULT_QUOTER_URL} {...field("quoterUrl")} />
        <button onClick={() => onSave({ ...draft, substrateRpc: draft.substrateRpc.trim() || DEFAULT_SETTINGS.substrateRpc })}>Apply</button>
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
function buildClient(settings: Settings, onLog: (entry: LogEntry) => void): Pick<Session, "intents" | "chains"> & { invalid?: string } {
  const build = (s: Settings) => {
    const intents = new TaoIntents({
      fetch: loggedFetch(onLog),
      ...(s.quoterUrl.trim() !== "" ? { quoterUrl: s.quoterUrl.trim() } : {}),
      // Blank keeps the SDK's default.
      rpcUrls: Object.fromEntries(
        Object.entries({ [ETHEREUM]: s.ethereumRpc.trim(), [SUBTENSOR_EVM]: s.subtensorRpc.trim() }).filter(([, url]) => url !== ""),
      ),
    });
    return { intents, chains: intents.getChains() };
  };
  try {
    return build(settings);
  } catch (e) {
    return { ...build(DEFAULT_SETTINGS), invalid: errorText(e) };
  }
}

function useClient() {
  const [settings, setSettings] = useState<Settings>(() => ({ ...DEFAULT_SETTINGS, ...load<Partial<Settings>>("settings", {}) }));
  const [log, setLog] = useState<LogEntry[]>([]);
  const client = useMemo(() => buildClient(settings, (entry) => setLog((all) => [entry, ...all].slice(0, 100))), [settings]);
  const apply = (next: Settings) => {
    save("settings", next);
    setSettings(next);
  };
  return { ...client, settings, apply, log };
}

/** The saved orders, and a counter that rises whenever balances may have moved. */
function useOrders() {
  const [refs, setRefs] = useState<OrderRef[]>(() => load<OrderRef[]>("orders", []));
  useEffect(() => save("orders", refs), [refs]);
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

function PageHeader() {
  return (
    <>
      <header>
        <h1>Intents SDK Playground</h1>
      </header>
      <p className="banner">Mainnet only: every swap here moves real funds.</p>
    </>
  );
}

function App() {
  const { intents, chains, invalid, settings, apply, log } = useClient();
  const [evm, setEvm] = useState<EvmWallet>();
  const [substrate, setSubstrate] = useState<SubstrateWallet>();
  const [form, setForm] = useState<SwapForm>(EMPTY_FORM);
  const [tab, setTab] = useState<Tab>("swap");
  const { refs, add, remove, refresh, changed } = useOrders();
  const rpc = settings.substrateRpc;
  const session: Session = { intents, chains, substrateRpc: rpc, evm, substrate };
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
      <PageHeader />
      <main className="grid">
        <div className="stack">
          <EvmCard wallet={evm} onWallet={setEvm} />
          <SubstrateCard rpc={rpc} wallet={substrate} onWallet={setSubstrate} />
          <Tabs tab={tab} setTab={setTab} panels={panels} />
        </div>
        <div className="stack">
          <Balances chains={chains} rpc={rpc} evm={evm?.address} coldkey={substrate?.address} refresh={refresh} onStake={payWithStake} />
          <Orders session={session} refs={refs} add={add} remove={remove} onSettled={changed} />
          <SettingsCard settings={settings} onSave={apply} />
          {invalid !== undefined && <pre className="error">Settings not applied: {invalid}</pre>}
        </div>
      </main>
      <QuoterLog log={log} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
