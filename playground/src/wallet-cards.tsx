// The two wallet cards.

import { useEffect, useState } from "react";
import type { SubstrateRpc } from "./networks";
import { useRun } from "./ui";
import { connectEvm, discoverEvm, extensionWallets, installedExtensions, seedWallet, type EvmOption, type EvmWallet, type SubstrateWallet } from "./wallets";

export function EvmCard({ wallet, onWallet }: { wallet?: EvmWallet; onWallet: (wallet?: EvmWallet) => void }) {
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

interface SubstrateProps {
  rpc: SubstrateRpc;
  onWallet: (wallet?: SubstrateWallet) => void;
}

export function SubstrateCard({ wallet, ...props }: SubstrateProps & { wallet?: SubstrateWallet }) {
  return (
    <section className="card">
      <h3>Substrate wallet</h3>
      {wallet !== undefined ? (
        <p>
          {wallet.name} · <code>{wallet.address}</code> <button onClick={() => props.onWallet(undefined)}>Disconnect</button>
        </p>
      ) : (
        <>
          <ExtensionPicker onWallet={props.onWallet} />
          <MnemonicForm {...props} />
        </>
      )}
    </section>
  );
}

/** Installed extensions, polled for a while because they inject a moment after the page loads. */
function useExtensions(): string[] {
  const [extensions, setExtensions] = useState(installedExtensions);
  useEffect(() => {
    const timer = setInterval(() => setExtensions(installedExtensions()), 500);
    const stop = setTimeout(() => clearInterval(timer), 5_000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, []);
  return extensions;
}

function ExtensionPicker({ onWallet }: Pick<SubstrateProps, "onWallet">) {
  const extensions = useExtensions();
  const [accounts, setAccounts] = useState<SubstrateWallet[]>();
  const { busy, run, view } = useRun();
  return (
    <>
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
      {view}
    </>
  );
}

function MnemonicForm({ rpc, onWallet }: SubstrateProps) {
  const [seed, setSeed] = useState("");
  const { busy, run, view } = useRun();
  const connect = () =>
    run(async () => {
      const found = await seedWallet(seed, rpc);
      setSeed("");
      onWallet(found);
    });
  return (
    <details>
      <summary>Use a mnemonic</summary>
      <p className="error">Use a throwaway wallet only.</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <label className="field">
          <span>Mnemonic (kept in memory only)</span>
          <input type="password" value={seed} onChange={(e) => setSeed(e.target.value)} autoComplete="off" />
        </label>
        <button disabled={busy || seed === ""}>Connect</button>
      </form>
      {view}
    </details>
  );
}
