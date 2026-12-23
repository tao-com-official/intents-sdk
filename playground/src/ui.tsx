// Shared pieces of the page: storage, error text, inputs and the runner of SDK actions.

import { isTaoIntentsError, type CallOptions, type ProgressEvent } from "@tao.com/intents-sdk";
import { useRef, useState, useSyncExternalStore } from "react";

// Per-viewer conveniences only: settings and order references. The mnemonic is never stored.
export function load<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(`intents-playground.${key}`);
    return value === null ? fallback : (JSON.parse(value) as T);
  } catch {
    return fallback;
  }
}
export function save(key: string, value: unknown) {
  try {
    localStorage.setItem(`intents-playground.${key}`, JSON.stringify(value));
  } catch {
    // private window: fine
  }
}

const stringify = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v), 2);

export function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // The SDK's errors carry what to do next: txHash, approvalTxHash, strandedAlpha, failures...
  if (isTaoIntentsError(error)) return `${error.message}\n${stringify({ ...error })}`;
  return error.message;
}

export const short = (id: string) => `${id.slice(0, 8)}…${id.slice(-6)}`;
export const required = (value: string, what: string) => {
  if (value.trim() === "") throw new Error(`Enter ${what}`);
  return value.trim();
};

export const Json = ({ value }: { value: unknown }) => <pre className="json">{stringify(value)}</pre>;

export function Text(props: { label: string; value: string; set: (v: string) => void; placeholder?: string }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input value={props.value} placeholder={props.placeholder} spellCheck={false} onChange={(e) => props.set(e.target.value)} />
    </label>
  );
}

export function Select(props: { label: string; value: string; set: (v: string) => void; options: Array<[value: string, label: string]>; disabled?: boolean }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value} disabled={props.disabled} onChange={(e) => props.set(e.target.value)}>
        {props.options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

let running = 0;
const listeners = new Set<() => void>();
function countRunning(change: 1 | -1) {
  running += change;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** Whether any card's action is running. */
export const useAnyRunning = () => useSyncExternalStore(subscribe, () => running > 0);

/** One run of an SDK action: busy flag, its progress events, error, and a way to stop waiting. */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [steps, setSteps] = useState<ProgressEvent[]>([]);
  const controller = useRef<AbortController>();
  const run = async (action: (options: Required<CallOptions>) => Promise<void>) => {
    controller.current = new AbortController();
    setBusy(true);
    countRunning(1);
    setError(undefined);
    setSteps([]);
    try {
      await action({ signal: controller.current.signal, onProgress: (e) => setSteps((all) => [...all, e]) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      countRunning(-1);
    }
  };
  const view = <RunView busy={busy} steps={steps} error={error} stop={() => controller.current?.abort()} />;
  return { busy, run, view };
}

function describe({ step: _, ...details }: ProgressEvent): string {
  if ("quote" in details) return `${details.quote.outputAmountFormatted ?? details.quote.outputAmount} ${details.quote.outputToken.symbol}`;
  return Object.entries(details)
    .map(([key, value]) => `${key}=${typeof value === "object" ? (value as { symbol?: string }).symbol : String(value)}`)
    .join(" ");
}

function RunView({ busy, steps, error, stop }: { busy: boolean; steps: ProgressEvent[]; error?: string; stop: () => void }) {
  return (
    <div aria-live="polite">
      {busy && (
        <p className="muted">
          Working… <button onClick={stop}>Stop waiting</button>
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
}
