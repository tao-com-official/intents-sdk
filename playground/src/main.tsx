import {
  DEFAULT_QUOTER_URL,
  isTaoIntentsError,
  TaoIntents,
  type CallOptions,
  type ChainConfig,
  type Order,
  type OrderRef,
  type OrderStatus,
  type ProgressEvent,
  type Quote,
  type WstRedeemEstimate,
} from "@tao.com/intents-sdk";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { formatUnits, parseUnits, type Address, type Hash } from "viem";

import { coldkeyBalances, mirrorOf, tokenBalances, type Stake, type TokenBalance } from "./balances";
import { ALPHA, chainsOf, changeForm, defaultRecipient, EMPTY_FORM, inputsOf, optionalNumber, outputsOf, toQuoteParams, type SwapForm } from "./routes";
import { connectEvm, discoverEvm, extensionWallets, installedExtensions, seedWallet, type EvmOption, type EvmWallet, type SubstrateWallet } from "./wallets";

// ---- helpers ---------------------------------------------------------------

// Per-viewer conveniences only: settings and order references. The mnemonic is never stored.
function load<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(`intents-playground.${key}`);
    return value === null ? fallback : (JSON.parse(value) as T);
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(`intents-playground.${key}`, JSON.stringify(value));
  } catch {
    // private window: fine
  }
}

const stringify = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v), 2);

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // The SDK's errors carry what to do next: txHash, approvalTxHash, strandedAlpha, failures...
  if (isTaoIntentsError(error)) return `${error.message}\n${stringify({ ...error })}`;
  return error.message;
}

const short = (id: string) => `${id.slice(0, 8)}…${id.slice(-6)}`;
const required = (value: string, what: string) => {
  if (value.trim() === "") throw new Error(`Enter ${what}`);
  return value.trim();
};

const Json = ({ value }: { value: unknown }) => <pre className="json">{stringify(value)}</pre>;

function Text(props: { label: string; value: string; set: (v: string) => void; placeholder?: string }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input value={props.value} placeholder={props.placeholder} spellCheck={false} onChange={(e) => props.set(e.target.value)} />
    </label>
  );
}

function Select(props: { label: string; value: string; set: (v: string) => void; options: Array<[value: string, label: string]> }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value} onChange={(e) => props.set(e.target.value)}>
        {props.options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** One run of an SDK action: busy flag, its progress events, error, and a way to stop waiting. */
function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [steps, setSteps] = useState<ProgressEvent[]>([]);
  const controller = useRef<AbortController>();
  const run = async (action: (options: Required<CallOptions>) => Promise<void>) => {
    controller.current = new AbortController();
    setBusy(true);
    setError(undefined);
    setSteps([]);
    try {
      await action({ signal: controller.current.signal, onProgress: (e) => setSteps((all) => [...all, e]) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const view: ReactNode = (
    <div aria-live="polite">
      {busy && (
        <p className="muted">
          Working… <button onClick={() => controller.current?.abort()}>Stop waiting</button>
        </p>
      )}
      {steps.length > 0 && (
        <ol className="steps">
          {steps.map((e, i) => (
            <li key={i}>
              {e.step} <code className="muted">{describe(e)}</code>
            </li>
          ))}
        </ol>
      )}
      {error !== undefined && <pre className="error">{error}</pre>}
    </div>
  );
  return { busy, run, view };
}

function describe({ step: _, ...details }: ProgressEvent): string {
  if ("quote" in details) return `${details.quote.outputAmountFormatted ?? details.quote.outputAmount} ${details.quote.outputToken.symbol}`;
  return Object.entries(details)
    .map(([key, value]) => `${key}=${typeof value === "object" ? (value as { symbol?: string }).symbol : String(value)}`)
    .join(" ");
}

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

// ---- wallets ---------------------------------------------------------------

function EvmCard({ wallet, onWallet }: { wallet?: EvmWallet; onWallet: (wallet?: EvmWallet) => void }) {
  const [options, setOptions] = useState<EvmOption[]>([]);
  const { busy, run, view } = useRun();
  useEffect(() => discoverEvm((o) => setOptions((all) => (all.some((a) => a.id === o.id) ? all : [...all, o]))), []);

  // Follow the account the user picks in the wallet: the SDK signs with that one.
  useEffect(() => {
    if (wallet === undefined) return;
    const changed = (accounts: string[]) => {
      if (accounts[0] === undefined) onWallet(undefined);
      else void connectEvm({ id: "", ...wallet }).then(onWallet, () => onWallet(undefined));
    };
    wallet.provider.on?.("accountsChanged", changed);
    return () => wallet.provider.removeListener?.("accountsChanged", changed);
  }, [wallet, onWallet]);

  return (
    <section className="card">
      <h3>EVM wallet</h3>
      {wallet !== undefined ? (
        <p>
          {wallet.name} · <code>{wallet.address}</code> <button onClick={() => onWallet(undefined)}>Disconnect</button>
        </p>
      ) : (
        <div className="row">
          {options.map((o) => (
            <button key={o.id} disabled={busy} onClick={() => void run(async () => onWallet(await connectEvm(o)))}>
              {o.name}
            </button>
          ))}
          {options.length === 0 && <p className="muted">No EVM wallet found. Install MetaMask, Rabby, Talisman… and reload.</p>}
        </div>
      )}
      {view}
    </section>
  );
}

function SubstrateCard({ rpc, wallet, onWallet }: { rpc: string; wallet?: SubstrateWallet; onWallet: (wallet?: SubstrateWallet) => void }) {
  const [extensions, setExtensions] = useState(installedExtensions);
  const [accounts, setAccounts] = useState<SubstrateWallet[]>();
  const [seed, setSeed] = useState("");
  const { busy, run, view } = useRun();
  // Extensions inject a moment after the page loads.
  useEffect(() => {
    const timer = setInterval(() => setExtensions(installedExtensions()), 500);
    const stop = setTimeout(() => clearInterval(timer), 5_000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, []);

  if (wallet !== undefined) {
    return (
      <section className="card">
        <h3>Substrate wallet</h3>
        <p>
          {wallet.name} · <code>{wallet.address}</code> <button onClick={() => onWallet(undefined)}>Disconnect</button>
        </p>
      </section>
    );
  }
  return (
    <section className="card">
      <h3>Substrate wallet</h3>
      <div className="row">
        {extensions.map((name) => (
          <button key={name} disabled={busy} onClick={() => void run(async () => setAccounts(await extensionWallets(name)))}>
            {name}
          </button>
        ))}
        {extensions.length === 0 && <p className="muted">No Polkadot extension found. Install TAO.com, Talisman, SubWallet… and reload.</p>}
      </div>
      {accounts?.length === 0 && <p className="muted">It shared no accounts: allow this site in the extension and pick it again.</p>}
      {accounts?.map((a) => (
        <p key={a.address}>
          <button onClick={() => onWallet(a)}>Use</button> {a.name} · <code>{a.address}</code>
        </p>
      ))}
      <details>
        <summary>Use a mnemonic</summary>
        <p className="error">This is mainnet: use a throwaway wallet only.</p>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const found = await seedWallet(seed, rpc);
              setSeed("");
              onWallet(found);
            });
          }}
        >
          <label className="field">
            <span>Mnemonic (kept in memory only)</span>
            <input type="password" value={seed} onChange={(e) => setSeed(e.target.value)} autoComplete="off" />
          </label>
          <button disabled={busy || seed === ""}>Connect</button>
        </form>
      </details>
      {view}
    </section>
  );
}

// ---- balances --------------------------------------------------------------

interface BalanceView {
  tokens?: TokenBalance[];
  mirror?: { mirror: string; stakes: Stake[] };
  coldkey?: { free: string; stakes: Stake[]; evm: Address };
  /** What a coldkey's own EVM address holds: refunds and stranded alpha. */
  coldkeyEvm?: { tokens: TokenBalance[]; mirror: { mirror: string; stakes: Stake[] } };
}

function Balances(props: {
  chains: ChainConfig[];
  rpc: string;
  evm?: EvmWallet;
  substrate?: SubstrateWallet;
  refresh: number;
  onStake: (payer: SwapForm["payer"], stake: Stake) => void;
}) {
  const { chains, rpc, refresh, onStake } = props;
  const evm = props.evm?.address;
  const coldkey = props.substrate?.address;
  const [view, setView] = useState<BalanceView>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let stale = false;
    setView({});
    setErrors([]);
    const put = (part: Promise<BalanceView>) =>
      void part.then(
        (found) => !stale && setView((all) => ({ ...all, ...found })),
        (e: unknown) => !stale && setErrors((all) => [...all, errorText(e)]),
      );
    const subtensor = chains.find((c) => c.substrateEvmCall);
    if (evm !== undefined) {
      put(tokenBalances(chains, evm).then((tokens) => ({ tokens })));
      if (subtensor) put(mirrorOf(subtensor, rpc, evm).then((mirror) => ({ mirror })));
    }
    if (coldkey !== undefined) {
      const own = coldkeyBalances(rpc, coldkey);
      put(own.then((found) => ({ coldkey: found })));
      if (subtensor) {
        // A failed `own` is already reported by the line above.
        void own.then(
          (o) =>
            put(
              Promise.all([tokenBalances([subtensor], o.evm), mirrorOf(subtensor, rpc, o.evm)]).then(([tokens, mirror]) => ({
                coldkeyEvm: { tokens, mirror },
              })),
            ),
          () => {},
        );
      }
    }
    return () => {
      stale = true;
    };
  }, [chains, rpc, evm, coldkey, refresh, again]);

  const tokenRows = (tokens: TokenBalance[] = []) =>
    tokens.map((t) => (
      <tr key={`${t.chain}${t.symbol}`}>
        <td>{t.symbol}</td>
        <td className="muted">{t.chain}</td>
        <td>{t.amount}</td>
        <td />
      </tr>
    ));
  const stakeRows = (stakes: Stake[] = [], payer?: SwapForm["payer"]) =>
    stakes.map((s) => (
      <tr key={`${s.netuid}${s.hotkey}`}>
        <td>SN{s.netuid}</td>
        <td>
          <code title={s.hotkey}>{short(s.hotkey)}</code>
        </td>
        <td>{s.amount} α</td>
        <td>{payer !== undefined && <button onClick={() => onStake(payer, s)}>Pay with it</button>}</td>
      </tr>
    ));

  return (
    <section className="card">
      <div className="row spread">
        <h3>Balances</h3>
        <button aria-label="Refresh balances" title="Refresh" onClick={() => setAgain((n) => n + 1)}>
          ↻
        </button>
      </div>
      {evm === undefined && coldkey === undefined && <p className="muted">Connect a wallet.</p>}
      {evm !== undefined && (
        <>
          <h4>EVM {short(evm)}</h4>
          {view.mirror !== undefined && (
            <p className="muted">
              Alpha it can pay with must be staked at its Substrate account <code>{view.mirror.mirror}</code>
            </p>
          )}
          <table>
            <tbody>
              {tokenRows(view.tokens)}
              {stakeRows(view.mirror?.stakes, "evm")}
            </tbody>
          </table>
        </>
      )}
      {coldkey !== undefined && (
        <>
          <h4>Coldkey {short(coldkey)}</h4>
          <table>
            <tbody>
              {view.coldkey !== undefined && tokenRows([{ chain: "Bittensor", symbol: "TAO", amount: view.coldkey.free }])}
              {stakeRows(view.coldkey?.stakes, "substrate")}
            </tbody>
          </table>
          {view.coldkey !== undefined && (
            <details>
              <summary>Its EVM address {short(view.coldkey.evm)} (refunds and stranded alpha: see Recover)</summary>
              <code>{view.coldkey.evm}</code>
              <table>
                <tbody>
                  {tokenRows(view.coldkeyEvm?.tokens)}
                  {stakeRows(view.coldkeyEvm?.mirror.stakes)}
                </tbody>
              </table>
            </details>
          )}
        </>
      )}
      {errors.map((e, i) => (
        <pre key={i} className="error">
          {e}
        </pre>
      ))}
    </section>
  );
}

// ---- swap ------------------------------------------------------------------

interface Session {
  intents: TaoIntents;
  chains: ChainConfig[];
  substrateRpc: string;
  evm?: EvmWallet;
  substrate?: SubstrateWallet;
}

function SwapCard(props: { session: Session; form: SwapForm; setForm: (form: SwapForm) => void; onOrder: (order: Order) => void }) {
  const { session, form, setForm, onOrder } = props;
  const { intents, chains, evm, substrate } = session;
  const { busy, run, view } = useRun();
  const { origin, destination } = chainsOf(form, chains);
  const change = (part: Partial<SwapForm>) => setForm(changeForm(form, part, chains));
  const field = (key: keyof SwapForm) => ({ value: String(form[key]), set: (v: string) => change({ [key]: v }) });

  // A quote belongs to the exact form, wallets and client it was asked with: anything else hides it.
  const inputs = JSON.stringify([form, evm?.address, substrate?.address]);
  const [quoted, setQuoted] = useState<{ quote: Quote; inputs: string; intents: TaoIntents }>();
  const quote = quoted?.inputs === inputs && quoted.intents === intents ? quoted.quote : undefined;
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (quote === undefined) return;
    setNow(Date.now() / 1000);
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, [quote]);
  const secondsLeft = quote === undefined ? 0 : Math.floor(quote.validUntil - now);

  const quoteParams = () => toQuoteParams(form, chains, { evm: evm?.address, coldkey: substrate?.address });
  const sendOptions = () => {
    const decimals = form.output === ALPHA ? 9 : destination.tokens.find((t) => t.symbol === form.output)!.decimals;
    return {
      minOutputAmount: form.minOutput.trim() === "" ? undefined : parseUnits(form.minOutput.trim(), decimals),
      swapSlippageBps: optionalNumber(form.swapSlippageBps),
      partnerId: form.partnerId.trim() || undefined,
    };
  };

  const getQuote = () =>
    run(async ({ signal }) => {
      required(form.amount, "an amount");
      setQuoted({ quote: await intents.getQuote(quoteParams(), { signal }), inputs, intents });
    });

  const open = (reviewed: Quote) =>
    run(async (options) => {
      const params = { quote: reviewed, ...sendOptions(), ...options };
      const { order } =
        form.payer === "evm"
          ? await intents.open({ ...params, wallet: evm!.provider })
          : await intents.open({ ...params, substrate: await substrate!.signer(session.substrateRpc) });
      setQuoted(undefined);
      onOrder(order);
    });

  const execute = () =>
    run(async (options) => {
      required(form.amount, "an amount");
      const { user: _user, substrateAccount: _account, ...route } = quoteParams();
      const params = { ...route, ...sendOptions(), slippageBps: optionalNumber(form.slippageBps), ...options };
      const { order } =
        form.payer === "evm"
          ? await intents.execute({ ...params, wallet: evm!.provider })
          : await intents.execute({ ...params, substrate: await substrate!.signer(session.substrateRpc) });
      onOrder(order);
    });

  const named = (symbols: string[]) => symbols.map((s): [string, string] => [s, s === ALPHA ? "Subnet alpha" : s]);
  const isAlpha = form.input === ALPHA || form.output === ALPHA;
  const receives = form.recipient.trim() || defaultRecipient(form, evm?.address, substrate?.address);
  return (
    <>
      <fieldset className="plain" disabled={busy}>
        <div className="row">
          <Select label="Pay from" options={[["evm", "EVM wallet"], ["substrate", "Substrate wallet"]]} {...field("payer")} />
          <Select
            label="Route"
            value={String(form.originChainId)}
            set={(v) => change({ originChainId: Number(v) })}
            options={chains
              .filter((c) => form.payer === "evm" || c.substrateEvmCall)
              .map((c) => [String(c.id), `${c.name} → ${chainsOf({ ...form, originChainId: c.id }, chains).destination.name}`])}
          />
        </div>
        <div className="row">
          <Text label={`Amount of ${form.input === ALPHA ? "alpha" : form.input}`} placeholder="0.0" {...field("amount")} />
          <Select label="Pay" options={named(inputsOf(origin, form.payer))} {...field("input")} />
          <Select label="Receive" options={named(outputsOf(destination))} {...field("output")} />
        </div>
        {isAlpha && (
          <div className="row">
            <Text label="Netuid (0 is root)" {...field("netuid")} />
            <Text
              label={form.input === ALPHA ? "Hotkey the alpha is staked to (required)" : "Validator hotkey"}
              placeholder={form.input === ALPHA ? "SS58" : "TAO.com validator"}
              {...field("hotkey")}
            />
          </div>
        )}
        <div className="row">
          <Text
            label={`Recipient on ${destination.name}${form.output === "TAO" ? " (EVM or SS58)" : form.output === ALPHA ? " (SS58)" : " (EVM)"}`}
            placeholder={receives ?? (form.payer === "evm" && form.output !== ALPHA ? evm?.address : undefined) ?? "required"}
            {...field("recipient")}
          />
          {form.output === "TAO" && substrate !== undefined && <button onClick={() => change({ recipient: substrate.address })}>My coldkey</button>}
        </div>
        <details>
          <summary>More options</summary>
          <div className="row">
            <Text label="Refund to (EVM)" placeholder="the payer" {...field("refundTo")} />
            <Text label="Fill deadline, minutes" placeholder="5, refreshed at open" {...field("fillMinutes")} />
            <Text label="Minimum output" placeholder="none" {...field("minOutput")} />
            <Text label="Input swap slippage, bps" placeholder="100" {...field("swapSlippageBps")} />
            <Text label="Re-quote slippage, bps (one-shot only)" placeholder="100" {...field("slippageBps")} />
            <Text label="Partner ID" placeholder="none" {...field("partnerId")} />
          </div>
        </details>
        <div className="row">
          <button className="primary" onClick={() => void getQuote()}>
            Get quote
          </button>
          <button onClick={() => void execute()} title="intents.execute(): quotes and goes straight to the wallet">
            One-shot swap, no review
          </button>
        </div>
        {quote !== undefined && (
          <div className="result">
            <h4>
              {quote.inputAmountFormatted} {quote.inputToken.symbol} → {quote.outputAmountFormatted ?? String(quote.outputAmount)} {quote.outputToken.symbol}
            </h4>
            <p className="muted">
              ${quote.inputUsd} → ${quote.outputUsd} · cost ${quote.fees?.totalUsd ?? "?"} ({quote.fees?.effectiveRateBps ?? "?"} bps)
              <br />
              to <code>{form.recipient.trim() || receives || quote.recipient}</code>
            </p>
            {secondsLeft > 0 ? (
              <button className="primary" onClick={() => void open(quote)}>
                Swap real funds ({secondsLeft}s left)
              </button>
            ) : (
              <p className="error">The quote expired: get a new one.</p>
            )}
            <details>
              <summary>Quote</summary>
              <Json value={quote} />
            </details>
          </div>
        )}
      </fieldset>
      {view}
    </>
  );
}

// ---- wst redeem ------------------------------------------------------------

function RedeemCard({ session, onDone }: { session: Session; onDone: () => void }) {
  const { intents, evm } = session;
  const [vault, setVault] = useState("wstTao");
  const [netuid, setNetuid] = useState("64");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState("");
  const [receiver, setReceiver] = useState("");
  const [estimate, setEstimate] = useState<WstRedeemEstimate>();
  const [txHash, setTxHash] = useState<string>();
  const { busy, run, view } = useRun();
  useEffect(() => setEstimate(undefined), [vault, netuid, amount, slippage]);
  const params = () => ({
    vault: vault === "wstTao" ? ("wstTao" as const) : { netuid: Number(required(netuid, "a netuid")) },
    amount: parseUnits(required(amount, "an amount"), 18),
    slippageBps: optionalNumber(slippage),
  });
  return (
    <>
      <p className="muted">Redeems wstTAO or a subnet's wstAlpha to native TAO on Subtensor EVM. Swap that TAO in the Swap tab.</p>
      <fieldset className="plain" disabled={busy}>
        <div className="row">
          <Select label="Vault" value={vault} set={setVault} options={[["wstTao", "wstTAO"], ["wstAlpha", "wstAlpha"]]} />
          {vault === "wstAlpha" && <Text label="Netuid" value={netuid} set={setNetuid} />}
          <Text label="Amount" value={amount} set={setAmount} placeholder="0.0" />
          <Text label="Slippage, bps" value={slippage} set={setSlippage} placeholder="100" />
          <Text label="Receiver (EVM)" value={receiver} set={setReceiver} placeholder={evm?.address ?? "the wallet"} />
        </div>
        <div className="row">
          <button onClick={() => void run(async ({ signal }) => setEstimate(await intents.estimateWstRedeem({ ...params(), signal })))}>Estimate</button>
          <button
            className="primary"
            disabled={evm === undefined || estimate === undefined}
            onClick={() =>
              void run(async (options) => {
                setTxHash(undefined);
                const to = receiver.trim() === "" ? undefined : (receiver.trim() as Address);
                setTxHash((await intents.wstRedeem({ ...params(), ...options, wallet: evm!.provider, receiver: to })).txHash);
                onDone();
              })
            }
          >
            Redeem real funds
          </button>
        </div>
      </fieldset>
      {estimate !== undefined && (
        <div className="result">
          <h4>
            ≈ {formatUnits(estimate.estimatedTaoOut, 18)} TAO, at least {formatUnits(estimate.minTaoOut, 18)}
          </h4>
          <Json value={estimate} />
        </div>
      )}
      {txHash !== undefined && (
        <p>
          Redeemed: <code>{txHash}</code>
        </p>
      )}
      {view}
    </>
  );
}

// ---- recover ---------------------------------------------------------------

function RecoverCard({ session, onDone }: { session: Session; onDone: () => void }) {
  const { intents, chains, evm, substrate } = session;
  const originChainId = chains.find((c) => c.substrateEvmCall)!.id;
  const [to, setTo] = useState("");
  const [token, setToken] = useState("USDC");
  const [netuid, setNetuid] = useState("64");
  const [hotkey, setHotkey] = useState("");
  const [done, setDone] = useState<unknown>();
  const { busy, run, view } = useRun();
  const recover = (action: (options: Required<CallOptions>) => Promise<unknown>) =>
    void run(async (options) => {
      setDone(undefined);
      setDone(await action(options));
      onDone();
    });
  const signer = () => {
    if (substrate === undefined) throw new Error("Connect the Substrate wallet that opened the order.");
    return substrate.signer(session.substrateRpc);
  };
  return (
    <>
      <p className="muted">For orders paid from the Substrate wallet: what is left at the EVM address the coldkey acts as (see Balances).</p>
      <fieldset className="plain" disabled={busy}>
        <h4>Refund of an unfilled order</h4>
        <div className="row">
          <Select label="Token" value={token} set={setToken} options={[["USDC", "USDC"], ["wTAO", "wTAO"]]} />
          <Text label="Send to (EVM)" value={to} set={setTo} placeholder={evm?.address ?? "required"} />
          <button
            onClick={() =>
              recover(async (o) => {
                const recipient = required(to.trim() || (evm?.address ?? ""), "an EVM address") as Address;
                return intents.recoverRefund({ ...o, substrate: await signer(), originChainId, to: recipient, token });
              })
            }
          >
            Recover all
          </button>
        </div>
        <h4>Alpha stranded by a reverted order</h4>
        <div className="row">
          <Text label="Netuid" value={netuid} set={setNetuid} />
          <Text label="Hotkey it is staked to" value={hotkey} set={setHotkey} placeholder="SS58" />
          <button
            onClick={() =>
              recover(async (o) =>
                intents.recoverStake({
                  ...o,
                  substrate: await signer(),
                  originChainId,
                  netuid: Number(required(netuid, "a netuid")),
                  hotkey: required(hotkey, "the hotkey"),
                }),
              )
            }
          >
            Move back to the coldkey
          </button>
        </div>
      </fieldset>
      {done !== undefined && <Json value={done} />}
      {view}
    </>
  );
}

// ---- orders ----------------------------------------------------------------

function OrderRow({ order, chains, onRemove, onSettled }: { order: Order; chains: ChainConfig[]; onRemove: () => void; onSettled: () => void }) {
  const [status, setStatus] = useState<OrderStatus>();
  const [error, setError] = useState<string>();
  const settled = useRef(onSettled);
  settled.current = onSettled;
  useEffect(() => {
    let first = true;
    return order.watch(
      (s) => {
        setStatus(s);
        setError(undefined);
        if (s.isFinal && !first) settled.current();
        first = false;
      },
      { onError: (e) => setError(errorText(e)) },
    );
  }, [order]);
  const name = (id: number) => chains.find((c) => c.id === id)?.name ?? id;
  const state = status?.state ?? "…";
  return (
    <tr>
      <td>
        <span className={`status ${state}`}>{state}</span>
      </td>
      <td>
        {name(order.originChainId)} → {name(order.destinationChainId)}
        <div className="muted">
          <code title={order.orderId}>{short(order.orderId)}</code> · fill by {new Date(order.fillDeadline * 1000).toLocaleString()}{" "}
          {order.explorerUrl !== undefined && (
            <a href={order.explorerUrl} target="_blank" rel="noreferrer">
              open tx
            </a>
          )}
        </div>
        {error !== undefined && <pre className="error">{error}</pre>}
      </td>
      <td>
        <button onClick={onRemove}>Forget</button>
      </td>
    </tr>
  );
}

function Orders(props: { session: Session; refs: OrderRef[]; add: (order: Order) => void; remove: (id: string) => void; onSettled: () => void }) {
  const { session, refs, add, remove, onSettled } = props;
  const { intents, chains } = session;
  const orders = useMemo(() => refs.map((ref) => intents.getOrder(ref)), [refs, intents]);
  const [chainId, setChainId] = useState("1");
  const [hash, setHash] = useState("");
  const { busy, run, view } = useRun();
  return (
    <section className="card">
      <h3>Orders</h3>
      <table>
        <tbody>
          {orders.map((o) => (
            <OrderRow key={o.orderId} order={o} chains={chains} onRemove={() => remove(o.orderId)} onSettled={onSettled} />
          ))}
        </tbody>
      </table>
      {orders.length === 0 && <p className="muted">None yet. Orders opened here are kept in this browser.</p>}
      <div className="row">
        <Select label="Track by transaction" value={chainId} set={setChainId} options={chains.map((c) => [String(c.id), c.name])} />
        <Text label="Opening transaction hash" value={hash} set={setHash} placeholder="0x…" />
        <button disabled={busy} onClick={() => void run(async () => add(await intents.getOrderByTransaction(Number(chainId), required(hash, "a hash") as Hash)))}>
          Track
        </button>
      </div>
      {view}
    </section>
  );
}

// ---- app -------------------------------------------------------------------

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

const TABS = { swap: "Swap", redeem: "Redeem wst", recover: "Recover" } as const;

function App() {
  const [settings, setSettings] = useState<Settings>(() => ({ ...DEFAULT_SETTINGS, ...load<Partial<Settings>>("settings", {}) }));
  const [evm, setEvm] = useState<EvmWallet>();
  const [substrate, setSubstrate] = useState<SubstrateWallet>();
  const [form, setForm] = useState<SwapForm>(EMPTY_FORM);
  const [tab, setTab] = useState<keyof typeof TABS>("swap");
  const [refs, setRefs] = useState<OrderRef[]>(() => load<OrderRef[]>("orders", []));
  const [refresh, setRefresh] = useState(0);
  const [log, setLog] = useState<LogEntry[]>([]);
  useEffect(() => save("orders", refs), [refs]);

  // One client per settings: each new one asks the Quoter which contract every chain runs.
  const { intents, chains, invalid } = useMemo(() => {
    const build = (s: Settings) => {
      const intents = new TaoIntents({
        fetch: loggedFetch((entry) => setLog((all) => [entry, ...all].slice(0, 100))),
        ...(s.quoterUrl.trim() !== "" ? { quoterUrl: s.quoterUrl.trim() } : {}),
        // Blank keeps the SDK's default.
        rpcUrls: Object.fromEntries(Object.entries({ 1: s.ethereumRpc.trim(), 964: s.subtensorRpc.trim() }).filter(([, url]) => url !== "")),
      });
      return { intents, chains: intents.getChains() };
    };
    try {
      return { ...build(settings), invalid: undefined };
    } catch (e) {
      return { ...build(DEFAULT_SETTINGS), invalid: errorText(e) };
    }
  }, [settings]);

  const session: Session = { intents, chains, substrateRpc: settings.substrateRpc, evm, substrate };
  const changed = useCallback(() => setRefresh((n) => n + 1), []);
  const addOrder = (order: Order) => {
    setRefs((all) => [order.toJSON(), ...all.filter((r) => r.orderId !== order.orderId)]);
    changed();
  };

  return (
    <>
      <header>
        <h1>Intents SDK Playground</h1>
      </header>
      <p className="banner">Mainnet only: every swap here moves real funds.</p>
      <main className="grid">
        <div className="stack">
          <EvmCard wallet={evm} onWallet={setEvm} />
          <SubstrateCard rpc={settings.substrateRpc} wallet={substrate} onWallet={setSubstrate} />
          <section className="card">
            <nav className="tabs">
              {Object.entries(TABS).map(([id, label]) => (
                <button key={id} className={id === tab ? "active" : ""} aria-pressed={id === tab} onClick={() => setTab(id as keyof typeof TABS)}>
                  {label}
                </button>
              ))}
            </nav>
            {/* Hidden, not unmounted: leaving a tab must not lose a running swap's progress. */}
            <div hidden={tab !== "swap"}>
              <SwapCard session={session} form={form} setForm={setForm} onOrder={addOrder} />
            </div>
            <div hidden={tab !== "redeem"}>
              <RedeemCard session={session} onDone={changed} />
            </div>
            <div hidden={tab !== "recover"}>
              <RecoverCard session={session} onDone={changed} />
            </div>
          </section>
        </div>
        <div className="stack">
          <Balances
            chains={chains}
            rpc={settings.substrateRpc}
            evm={evm}
            substrate={substrate}
            refresh={refresh}
            onStake={(payer, s) => {
              setTab("swap");
              const change = { payer, originChainId: 964, input: ALPHA, netuid: String(s.netuid), hotkey: s.hotkey, amount: s.amount };
              setForm(changeForm(form, change, chains));
            }}
          />
          <Orders
            session={session}
            refs={refs}
            add={addOrder}
            remove={(id) => setRefs((all) => all.filter((r) => r.orderId !== id))}
            onSettled={changed}
          />
          <SettingsCard
            settings={settings}
            onSave={(next) => {
              save("settings", next);
              setSettings(next);
            }}
          />
          {invalid !== undefined && <pre className="error">Settings not applied: {invalid}</pre>}
        </div>
      </main>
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
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
