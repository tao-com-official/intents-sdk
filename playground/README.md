# Intents SDK Playground

A local page that drives `@tao.com/intents-sdk` from `../src`, so an SDK change shows here without a build.

```sh
npm ci            # in the repo root: the SDK takes viem from there
cd playground
npm ci
npm run dev       # http://localhost:5173
```

Pick the network at the top. Switching disconnects the wallets. It is locked while a swap, redeem or any other action is running.

- **Testnet** (default): Sepolia ↔ Subtensor testnet (945), with the dev Quoter and solver. The SDK has no testnet built in, so [`src/networks.ts`](src/networks.ts) passes it in through the `chains` option, with the V2 settlers the dev solver fills from. They refuse root stake (`SN0`). Subnets with wstAlpha: 288, 333, 418. Gas needs Sepolia ETH and testnet TAO; test USDC (addresses in `networks.ts`) has a `mint(address,uint256)` anyone can call.
- **Mainnet**: the SDK's own configuration. Every swap moves real funds, so start with small amounts.

The dev Quoter allows no localhost origin, so the Vite server proxies it (`vite.config.ts`).

- **Wallets:** connect an EVM wallet (any browser wallet) and a Substrate one (any Polkadot extension, or a mnemonic kept in page memory only: use a throwaway one) side by side. Either pays, and the other is the default recipient where the route needs it.
- **Swap:** *Get quote* then *Swap* runs `getQuote` + `open` on the quote you reviewed. *One-shot swap* runs `execute`, which goes straight to the wallet. Changing any field or wallet drops the quote.
- **Redeem wst:** wstTAO or a subnet's wstAlpha to native TAO (`estimateWstRedeem`, `wstRedeem`).
- **Recover:** `recoverRefund` and `recoverStake`, for orders paid from the Substrate wallet.
- **Orders:** kept in this browser and watched until filled or refunded. Any order can be added by its opening transaction.
- **Balances:** tokens on both chains and subnet stakes; *Pay with it* fills the form from a stake.
- **Settings:** RPCs and the Quoter URL. The default public RPCs are rate limited.

| Pays | Route | From | To |
| --- | --- | --- | --- |
| EVM wallet | Ethereum / Sepolia → Subtensor EVM | USDC, ETH | USDC, wTAO, TAO (EVM address or coldkey), subnet alpha (coldkey) |
| EVM wallet | Subtensor EVM → Ethereum / Sepolia | USDC, wTAO, TAO, subnet alpha | USDC, ETH |
| Substrate wallet | Subtensor EVM → Ethereum / Sepolia | TAO, subnet alpha | USDC, ETH |

An EVM wallet pays alpha only from the Substrate account its address maps to, shown under Balances.

Quotes go to the Quoter without an API key: the SDK refuses a key in a browser. To test with one, point the Quoter URL at a backend that adds it.
