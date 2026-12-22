// The Balances card: what the connected wallets hold, and what a coldkey's own EVM address was left with.

import { substrateEvmAddress, type ChainConfig } from "@tao.com/intents-sdk";
import { useEffect, useState } from "react";
import type { Address } from "viem";

import { coldkeyBalances, mirrorOf, tokenBalances, type Stake, type TokenBalance } from "./balances";
import type { SubstrateRpc } from "./networks";
import type { SwapForm } from "./routes";
import { errorText, short } from "./ui";

interface Mirror {
  mirror: string;
  stakes: Stake[];
}

interface BalanceView {
  tokens?: TokenBalance[];
  mirror?: Mirror;
  coldkey?: { free: string; stakes: Stake[] };
  /** What a coldkey's own EVM address holds: refunds and stranded alpha. */
  coldkeyEvm?: { tokens: TokenBalance[]; mirror: Mirror };
}

interface Owners {
  chains: ChainConfig[];
  rpc: SubstrateRpc;
  evm?: Address;
  coldkey?: string;
}

/** Reads the parts of the view on their own, so one failing RPC doesn't hide the rest. */
function readParts({ chains, rpc, evm, coldkey }: Owners): Array<Promise<BalanceView>> {
  const parts: Array<Promise<BalanceView>> = [];
  const subtensor = chains.find((c) => c.substrateEvmCall);
  if (evm !== undefined) {
    parts.push(tokenBalances(chains, evm).then((tokens) => ({ tokens })));
    if (subtensor) parts.push(mirrorOf(subtensor, rpc, evm).then((mirror) => ({ mirror })));
  }
  if (coldkey !== undefined) {
    parts.push(coldkeyBalances(rpc, coldkey).then((found) => ({ coldkey: found })));
    if (subtensor) {
      const own = substrateEvmAddress(coldkey);
      parts.push(
        Promise.all([tokenBalances([subtensor], own), mirrorOf(subtensor, rpc, own)]).then(([tokens, mirror]) => ({ coldkeyEvm: { tokens, mirror } })),
      );
    }
  }
  return parts;
}

function useBalances({ chains, rpc, evm, coldkey }: Owners, refresh: number) {
  const [view, setView] = useState<BalanceView>({});
  const [errors, setErrors] = useState<string[]>([]);
  useEffect(() => {
    let stale = false;
    setView({});
    setErrors([]);
    for (const part of readParts({ chains, rpc, evm, coldkey })) {
      void part.then(
        (found) => !stale && setView((all) => ({ ...all, ...found })),
        (e: unknown) => !stale && setErrors((all) => [...all, errorText(e)]),
      );
    }
    return () => {
      stale = true;
    };
  }, [chains, rpc, evm, coldkey, refresh]);
  return { view, errors };
}

function TokenRows({ tokens = [] }: { tokens?: TokenBalance[] }) {
  return tokens.map((t) => (
    <tr key={`${t.chain}${t.symbol}`}>
      <td>{t.symbol}</td>
      <td className="muted">{t.chain}</td>
      <td>{t.amount}</td>
      <td />
    </tr>
  ));
}

function StakeRows({ stakes = [], pay }: { stakes?: Stake[]; pay?: (stake: Stake) => void }) {
  return stakes.map((s) => (
    <tr key={`${s.netuid}${s.hotkey}`}>
      <td>SN{s.netuid}</td>
      <td>
        <code title={s.hotkey}>{short(s.hotkey)}</code>
      </td>
      <td>{s.amount} α</td>
      <td>{pay !== undefined && <button onClick={() => pay(s)}>Pay with it</button>}</td>
    </tr>
  ));
}

function EvmBalances({ address, view, pay }: { address: Address; view: BalanceView; pay: (stake: Stake) => void }) {
  return (
    <>
      <h4>EVM {short(address)}</h4>
      {view.mirror !== undefined && (
        <p className="muted">
          Alpha it can pay with must be staked at its Substrate account <code>{view.mirror.mirror}</code>
        </p>
      )}
      <table>
        <tbody>
          <TokenRows tokens={view.tokens} />
          <StakeRows stakes={view.mirror?.stakes} pay={pay} />
        </tbody>
      </table>
    </>
  );
}

function ColdkeyBalances({ address, view, pay }: { address: string; view: BalanceView; pay: (stake: Stake) => void }) {
  const own = substrateEvmAddress(address);
  return (
    <>
      <h4>Coldkey {short(address)}</h4>
      <table>
        <tbody>
          {view.coldkey !== undefined && <TokenRows tokens={[{ chain: "Bittensor", symbol: "TAO", amount: view.coldkey.free }]} />}
          <StakeRows stakes={view.coldkey?.stakes} pay={pay} />
        </tbody>
      </table>
      <details>
        <summary>Its EVM address {short(own)} (refunds and stranded alpha: see Recover)</summary>
        <code>{own}</code>
        <table>
          <tbody>
            <TokenRows tokens={view.coldkeyEvm?.tokens} />
            <StakeRows stakes={view.coldkeyEvm?.mirror.stakes} />
          </tbody>
        </table>
      </details>
    </>
  );
}

export function Balances(props: Owners & { refresh: number; onStake: (payer: SwapForm["payer"], stake: Stake) => void }) {
  const { evm, coldkey, refresh, onStake } = props;
  const [again, setAgain] = useState(0);
  const { view, errors } = useBalances(props, refresh + again);
  return (
    <section className="card">
      <div className="row spread">
        <h3>Balances</h3>
        <button aria-label="Refresh balances" title="Refresh" onClick={() => setAgain((n) => n + 1)}>
          ↻
        </button>
      </div>
      {evm === undefined && coldkey === undefined && <p className="muted">Connect a wallet.</p>}
      {evm !== undefined && <EvmBalances address={evm} view={view} pay={(s) => onStake("evm", s)} />}
      {coldkey !== undefined && <ColdkeyBalances address={coldkey} view={view} pay={(s) => onStake("substrate", s)} />}
      {errors.map((e, i) => (
        <pre key={i} className="error">
          {e}
        </pre>
      ))}
    </section>
  );
}
