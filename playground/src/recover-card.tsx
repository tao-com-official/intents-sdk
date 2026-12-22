// The Recover tab: what an order paid from the Substrate wallet left at the coldkey's own EVM address.

import type { CallOptions } from "@tao.com/intents-sdk";
import { useState } from "react";
import type { Address } from "viem";

import { DEFAULT_NETUID } from "./routes";
import { substrateSignerOf, subtensorOf, type Session } from "./session";
import { Json, required, Select, Text, useRun } from "./ui";

interface Props {
  session: Session;
  recover: (action: (options: CallOptions) => Promise<unknown>) => void;
}

function RefundForm({ session, recover }: Props) {
  const [to, setTo] = useState("");
  const [token, setToken] = useState("USDC");
  const self = session.evm?.address;
  const send = () =>
    recover(async (options) => {
      const recipient = required(to.trim() || (self ?? ""), "an EVM address") as Address;
      const substrate = await substrateSignerOf(session);
      return session.intents.recoverRefund({ ...options, substrate, originChainId: subtensorOf(session.chains).id, to: recipient, token });
    });
  return (
    <>
      <h4>Refund of an unfilled order</h4>
      <div className="row">
        <Select label="Token" value={token} set={setToken} options={[["USDC", "USDC"], ["wTAO", "wTAO"]]} />
        <Text label="Send to (EVM)" value={to} set={setTo} placeholder={self ?? "required"} />
        <button onClick={send}>Recover all</button>
      </div>
    </>
  );
}

function StakeForm({ session, recover }: Props) {
  const [netuid, setNetuid] = useState(DEFAULT_NETUID);
  const [hotkey, setHotkey] = useState("");
  const send = () =>
    recover(async (options) => {
      const stake = { netuid: Number(required(netuid, "a netuid")), hotkey: required(hotkey, "the hotkey") };
      const substrate = await substrateSignerOf(session);
      return session.intents.recoverStake({ ...options, ...stake, substrate, originChainId: subtensorOf(session.chains).id });
    });
  return (
    <>
      <h4>Alpha stranded by a reverted order</h4>
      <div className="row">
        <Text label="Netuid" value={netuid} set={setNetuid} />
        <Text label="Hotkey it is staked to" value={hotkey} set={setHotkey} placeholder="SS58" />
        <button onClick={send}>Move back to the coldkey</button>
      </div>
    </>
  );
}

export function RecoverCard({ session, onDone }: { session: Session; onDone: () => void }) {
  const [done, setDone] = useState<unknown>();
  const { busy, run, view } = useRun();
  const recover: Props["recover"] = (action) =>
    void run(async (options) => {
      setDone(undefined);
      setDone(await action(options));
      onDone();
    });
  return (
    <>
      <p className="muted">For orders paid from the Substrate wallet: what is left at the EVM address the coldkey acts as (see Balances).</p>
      <fieldset className="plain" disabled={busy}>
        <RefundForm session={session} recover={recover} />
        <StakeForm session={session} recover={recover} />
      </fieldset>
      {done !== undefined && <Json value={done} />}
      {view}
    </>
  );
}
