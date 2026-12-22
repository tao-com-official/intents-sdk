# Intents SDK Playground

A local page that drives `@tao.com/intents-sdk` from `../src`, so an SDK change shows here without a build.

```sh
npm ci            # in the repo root: the SDK takes viem from there
cd playground
npm ci
npm run dev       # http://localhost:5173
```

**Mainnet only**: the SDK has no testnet deployment built in, so every swap moves real funds. Start with small amounts.

- **Wallets:** connect an EVM wallet (any browser wallet) and a Substrate one (any Polkadot extension, or a mnemonic kept in page memory only: use a throwaway one) side by side. Either pays, and the other is the default recipient where the route needs it.
- **Swap:** *Get quote* then *Swap* runs `getQuote` + `open` on the quote you reviewed. *One-shot swap* runs `execute`, which goes straight to the wallet. Changing any field or wallet drops the quote.
- **Redeem wst:** wstTAO or a subnet's wstAlpha to native TAO (`estimateWstRedeem`, `wstRedeem`).
- **Recover:** `recoverRefund` and `recoverStake`, for orders paid from the Substrate wallet.
- **Orders:** kept in this browser and watched until filled or refunded. Any order can be added by its opening transaction.
- **Balances:** tokens on both chains and subnet stakes; *Pay with it* fills the form from a stake.
- **Settings:** RPCs and the Quoter URL. The default public RPCs are rate limited.

| Pays | Route | From | To |
| --- | --- | --- | --- |
| EVM wallet | Ethereum → Subtensor EVM | USDC, ETH | USDC, wTAO, TAO (EVM address or coldkey), subnet alpha (coldkey) |
| EVM wallet | Subtensor EVM → Ethereum | USDC, wTAO, TAO, subnet alpha | USDC, ETH |
| Substrate wallet | Subtensor EVM → Ethereum | TAO, subnet alpha | USDC, ETH |

An EVM wallet pays alpha only from the Substrate account its address maps to, shown under Balances.

Quotes go to the Quoter without an API key: the SDK refuses a key in a browser. To test with one, point the Quoter URL at a backend that adds it.
