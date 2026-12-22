// The Orders card: every order opened or added here, watched until it settles.

import { ETHEREUM, type ChainConfig, type Order, type OrderRef, type OrderStatus } from "@tao.com/intents-sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Hash } from "viem";

import type { Session } from "./session";
import { errorText, required, Select, short, Text, useRun } from "./ui";

/** The order's live status; `onSettled` runs when it settles while on the page, not for one already final. */
function useOrderStatus(order: Order, onSettled: () => void) {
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
  return { status, error };
}

function OrderRow({ order, chains, onRemove, onSettled }: { order: Order; chains: ChainConfig[]; onRemove: () => void; onSettled: () => void }) {
  const { status, error } = useOrderStatus(order, onSettled);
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

export function Orders(props: { session: Session; refs: OrderRef[]; add: (order: Order) => void; remove: (id: string) => void; onSettled: () => void }) {
  const { session, refs, add, remove, onSettled } = props;
  const { intents, chains } = session;
  const orders = useMemo(() => refs.map((ref) => intents.getOrder(ref)), [refs, intents]);
  const [chainId, setChainId] = useState(String(ETHEREUM));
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
