// The Redeem tab: wstTAO or a subnet's wstAlpha to native TAO.

import type { CallOptions, WstRedeemEstimate } from "@tao.com/intents-sdk";
import { useState } from "react";
import { formatUnits, type Address } from "viem";

import { optionalNumber, toWstAmount } from "./routes";
import { evmOf, fundsOf, subtensorOf, type Session } from "./session";
import { Json, required, Select, Text, useRun } from "./ui";

const EMPTY = { vault: "wstTao", netuid: "", amount: "", slippage: "", receiver: "" };
type RedeemForm = typeof EMPTY;

const toParams = (form: RedeemForm, { chains }: Session) => ({
  chainId: subtensorOf(chains).id,
  vault: form.vault === "wstTao" ? ("wstTao" as const) : { netuid: Number(required(form.netuid, "a netuid")) },
  amount: toWstAmount(form.amount),
  slippageBps: optionalNumber(form.slippage),
});

function RedeemFields({ form, set, self }: { form: RedeemForm; set: (form: RedeemForm) => void; self?: string }) {
  const bind = (key: keyof RedeemForm) => ({ value: form[key], set: (v: string) => set({ ...form, [key]: v }) });
  return (
    <div className="row">
      <Select label="Vault" options={[["wstTao", "wstTAO"], ["wstAlpha", "wstAlpha"]]} {...bind("vault")} />
      {form.vault === "wstAlpha" && <Text label="Netuid" {...bind("netuid")} />}
      <Text label="Amount" placeholder="0.0" {...bind("amount")} />
      <Text label="Slippage, bps" placeholder="100" {...bind("slippage")} />
      <Text label="Receiver (EVM)" placeholder={self ?? "the wallet"} {...bind("receiver")} />
    </div>
  );
}

function Estimate({ estimate }: { estimate: WstRedeemEstimate }) {
  return (
    <div className="result">
      <h4>
        ≈ {formatUnits(estimate.estimatedTaoOut, 18)} TAO, at least {formatUnits(estimate.minTaoOut, 18)}
      </h4>
      <p className="muted">Preview only. Redeem estimates again, so the minimum you sign can be lower than this one.</p>
      <Json value={estimate} />
    </div>
  );
}

export function RedeemCard({ session, onDone }: { session: Session; onDone: () => void }) {
  const { intents, evm } = session;
  const [form, setForm] = useState({ ...EMPTY, netuid: session.network.netuid });
  const [estimated, setEstimated] = useState<{ form: RedeemForm; estimate: WstRedeemEstimate }>();
  const [txHash, setTxHash] = useState<string>();
  const { busy, run, view } = useRun();
  // An estimate belongs to the form it was asked with.
  const estimate = estimated?.form === form ? estimated.estimate : undefined;
  const preview = () => run(async ({ signal }) => setEstimated({ form, estimate: await intents.estimateWstRedeem({ ...toParams(form, session), signal }) }));
  const redeem = async (options: CallOptions) => {
    setTxHash(undefined);
    const receiver = (form.receiver.trim() || undefined) as Address | undefined;
    const result = await intents.wstRedeem({ ...toParams(form, session), ...options, wallet: evmOf(session).provider, receiver });
    setTxHash(result.txHash);
    onDone();
  };
  return (
    <>
      <p className="muted">Redeems wstTAO or a subnet's wstAlpha to native TAO on Subtensor EVM. Swap that TAO in the Swap tab.</p>
      <fieldset className="plain" disabled={busy}>
        <RedeemFields form={form} set={setForm} self={evm?.address} />
        <div className="row">
          <button onClick={() => void preview()}>Estimate</button>
          <button className="primary" disabled={evm === undefined || estimate === undefined} onClick={() => void run(redeem)}>
            Redeem {fundsOf(session)}
          </button>
        </div>
      </fieldset>
      {estimate !== undefined && <Estimate estimate={estimate} />}
      {txHash !== undefined && (
        <p>
          Redeemed: <code>{txHash}</code>
        </p>
      )}
      {view}
    </>
  );
}
