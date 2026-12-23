// The Swap tab: the route form, the quote under review, and `open` / `execute`.

import type { Order, Quote, TaoIntents } from "@tao.com/intents-sdk";
import { useEffect, useState } from "react";

import { ALPHA, chainsOf, changeForm, defaultRecipient, inputsOf, optionalNumber, outputsOf, toQuoteParams, toSendOptions, type SwapForm } from "./routes";
import { evmOf, fundsOf, substrateSignerOf, type Session } from "./session";
import { Json, required, Select, Text, useRun } from "./ui";

interface FormProps {
  session: Session;
  form: SwapForm;
  change: (part: Partial<SwapForm>) => void;
}

/** `value` and `set` of a text or select field bound to one key of the form. */
const bind = ({ form, change }: FormProps, key: Exclude<keyof SwapForm, "originChainId">) => ({
  value: form[key],
  set: (v: string) => change({ [key]: v }),
});

function RouteFields(props: FormProps) {
  const { form, change } = props;
  const { chains } = props.session;
  const { origin, destination } = chainsOf(form, chains);
  const named = (symbols: string[]) => symbols.map((s): [string, string] => [s, s === ALPHA ? "Subnet alpha" : s]);
  return (
    <>
      <div className="row">
        <Select label="Pay from" options={[["evm", "EVM wallet"], ["substrate", "Substrate wallet"]]} {...bind(props, "payer")} />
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
        <Text label={`Amount of ${form.input === ALPHA ? "alpha" : form.input}`} placeholder="0.0" {...bind(props, "amount")} />
        <Select label="Pay" options={named(inputsOf(origin, form.payer))} {...bind(props, "input")} />
        <Select label="Receive" options={named(outputsOf(destination))} {...bind(props, "output")} />
      </div>
    </>
  );
}

function AlphaFields(props: FormProps) {
  const pays = props.form.input === ALPHA;
  if (!pays && props.form.output !== ALPHA) return null;
  return (
    <div className="row">
      <Text label={props.session.network.testnet ? "Netuid (V2 refuses 0, root)" : "Netuid (0 is root)"} {...bind(props, "netuid")} />
      <Text
        label={pays ? "Hotkey the alpha is staked to (required)" : "Validator hotkey"}
        placeholder={pays ? "SS58" : "TAO.com validator"}
        {...bind(props, "hotkey")}
      />
    </div>
  );
}

const RECIPIENT_KINDS: Record<string, string> = { TAO: "EVM or SS58", [ALPHA]: "SS58" };

/** Who a blank recipient means, for display; `undefined` when the route needs one typed in. */
function blankRecipient(form: SwapForm, { evm, substrate }: Session): string | undefined {
  const picked = defaultRecipient(form, evm?.address, substrate?.address);
  return picked ?? (form.payer === "evm" && form.output !== ALPHA ? evm?.address : undefined);
}

function RecipientField(props: FormProps) {
  const { form, change, session } = props;
  const { destination } = chainsOf(form, session.chains);
  const coldkey = session.substrate?.address;
  return (
    <div className="row">
      <Text
        label={`Recipient on ${destination.name} (${RECIPIENT_KINDS[form.output] ?? "EVM"})`}
        placeholder={blankRecipient(form, session) ?? "required"}
        {...bind(props, "recipient")}
      />
      {form.output === "TAO" && coldkey !== undefined && <button onClick={() => change({ recipient: coldkey })}>My coldkey</button>}
    </div>
  );
}

function MoreOptions(props: FormProps) {
  return (
    <details>
      <summary>More options</summary>
      <div className="row">
        <Text label="Refund to (EVM)" placeholder="the payer" {...bind(props, "refundTo")} />
        <Text label="Fill deadline, minutes" placeholder="5, refreshed at open" {...bind(props, "fillMinutes")} />
        <Text label="Minimum output" placeholder="none" {...bind(props, "minOutput")} />
        <Text label="Input swap slippage, bps" placeholder="100" {...bind(props, "swapSlippageBps")} />
        <Text label="Re-quote slippage, bps (one-shot only)" placeholder="100" {...bind(props, "slippageBps")} />
        <Text label="Partner ID" placeholder="none" {...bind(props, "partnerId")} />
      </div>
    </details>
  );
}

function useSecondsLeft(quote: Quote): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    setNow(Date.now() / 1000);
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, [quote]);
  return Math.floor(quote.validUntil - now);
}

function QuoteResult({ quote, recipient, funds, open }: { quote: Quote; recipient?: string; funds: string; open: () => void }) {
  const secondsLeft = useSecondsLeft(quote);
  return (
    <div className="result">
      <h4>
        {quote.inputAmountFormatted} {quote.inputToken.symbol} → {quote.outputAmountFormatted ?? String(quote.outputAmount)} {quote.outputToken.symbol}
      </h4>
      <p className="muted">
        ${quote.inputUsd} → ${quote.outputUsd} · cost ${quote.fees?.totalUsd ?? "?"} ({quote.fees?.effectiveRateBps ?? "?"} bps)
        <br />
        to <code>{recipient}</code>
      </p>
      {secondsLeft > 0 ? (
        <button className="primary" onClick={open}>
          Swap {funds} ({secondsLeft}s left)
        </button>
      ) : (
        <p className="error">The quote expired: get a new one.</p>
      )}
      <details>
        <summary>Quote</summary>
        <Json value={quote} />
      </details>
    </div>
  );
}

function useSwap(session: Session, form: SwapForm, onOrder: (order: Order) => void) {
  const { intents, chains, evm, substrate } = session;
  const { busy, run, view } = useRun();
  // A quote belongs to the exact form, wallets and client it was asked with: anything else hides it.
  const inputs = JSON.stringify([form, evm?.address, substrate?.address]);
  const [quoted, setQuoted] = useState<{ quote: Quote; inputs: string; intents: TaoIntents }>();
  const quote = quoted?.inputs === inputs && quoted.intents === intents ? quoted.quote : undefined;
  const quoteParams = () => {
    required(form.amount, "an amount");
    return toQuoteParams(form, chains, { evm: evm?.address, coldkey: substrate?.address });
  };

  const getQuote = () => run(async ({ signal }) => setQuoted({ quote: await intents.getQuote(quoteParams(), { signal }), inputs, intents }));

  const open = (reviewed: Quote) =>
    run(async (options) => {
      const params = { quote: reviewed, ...toSendOptions(form, chains), ...options };
      const { order } =
        form.payer === "evm"
          ? await intents.open({ ...params, wallet: evmOf(session).provider })
          : await intents.open({ ...params, substrate: await substrateSignerOf(session) });
      setQuoted(undefined);
      onOrder(order);
    });

  const execute = () =>
    run(async (options) => {
      const { user: _user, substrateAccount: _account, ...route } = quoteParams();
      const params = { ...route, ...toSendOptions(form, chains), slippageBps: optionalNumber(form.slippageBps), ...options };
      const { order } =
        form.payer === "evm"
          ? await intents.execute({ ...params, wallet: evmOf(session).provider })
          : await intents.execute({ ...params, substrate: await substrateSignerOf(session) });
      onOrder(order);
    });
  return { busy, view, quote, getQuote, open, execute };
}

export function SwapCard(props: { session: Session; form: SwapForm; setForm: (form: SwapForm) => void; onOrder: (order: Order) => void }) {
  const { session, form, setForm, onOrder } = props;
  const { busy, view, quote, getQuote, open, execute } = useSwap(session, form, onOrder);
  const fields: FormProps = { session, form, change: (part) => setForm(changeForm(form, part, session.chains)) };
  return (
    <>
      <fieldset className="plain" disabled={busy}>
        <RouteFields {...fields} />
        <AlphaFields {...fields} />
        <RecipientField {...fields} />
        <MoreOptions {...fields} />
        <div className="row">
          <button className="primary" onClick={() => void getQuote()}>
            Get quote
          </button>
          <button onClick={() => void execute()} title="intents.execute(): quotes and goes straight to the wallet">
            One-shot swap, no review
          </button>
        </div>
        {quote !== undefined && (
          <QuoteResult
            quote={quote}
            recipient={form.recipient.trim() || blankRecipient(form, session)}
            funds={fundsOf(session)}
            open={() => void open(quote)}
          />
        )}
      </fieldset>
      {view}
    </>
  );
}
