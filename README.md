# Qift

Swap any Solana token into a gift card code. The code is sealed to your wallet with ML-KEM-768,
every purchase gets an ML-DSA-65 signed receipt, and revealing a code is recorded once ("measure once").

Qift has no dependencies to install. You only need Node.js.

---

## 1. Run it on your computer (2 minutes, no accounts)

1. Install **Node.js 20 or newer** from https://nodejs.org (pick the LTS button).
2. Unzip this folder, then open a terminal in it:
   - **Mac:** right-click the folder in Finder › *New Terminal at Folder*
   - **Windows:** open the folder, click the address bar, type `cmd`, press Enter
3. Run:
   ```
   npm start
   ```
4. Open **http://localhost:8787** in Chrome, Brave or Edge.

That's **demo mode**. It runs a small Solana chain, a Jupiter stand-in and a Reloadly stand-in inside
the server, so every part of the site works with fake money:

- Press **Connect wallet › Qift Demo Wallet**. It's a real Solana wallet that lives in your browser,
  it gets 5 SOL, 500 USDC and some memecoins automatically
- Swap SOL, USDC or any memecoin for a card, open a box, reveal a code, check a receipt on Verify
- Demo data resets every time you restart the server

To stop the server press `Ctrl + C` in the terminal.

---

## 2. Test on real networks for $0 (devnet + Reloadly sandbox)

This uses the real Solana devnet and Reloadly's real sandbox API. Nothing costs money and the codes
are sandbox codes with no value.

**a. Reloadly sandbox keys (free)**
1. Sign up at https://www.reloadly.com
2. In the dashboard switch to **Test mode**, then open the developer / API settings page
3. Copy the **Client ID** and **Client Secret** for the *Gift Cards* product

**b. Wallets on devnet (free)**
1. Phantom › Settings › Developer Settings › turn on **Testnet mode** and pick **Solana Devnet**
2. In Phantom add a second account, call it *Qift treasury*. Copy its address. This receives payments
3. Get free devnet SOL for your normal account at https://faucet.solana.com
4. Optional: get free devnet USDC at https://faucet.circle.com (pick Solana Devnet)

**c. Settings**
1. Copy `.env.example` to a new file called `.env`
2. Fill in:
   ```
   QIFT_MODE=test
   TREASURY_ADDRESS=  (the treasury account address)
   RELOADLY_CLIENT_ID=
   RELOADLY_CLIENT_SECRET=
   ```
3. Optional, for automatic refunds: in Phantom open the *Qift treasury* account › Settings ›
   Show Private Key, and paste it as `TREASURY_SECRET`. Only do this with an account made just for Qift.
   The treasury also needs a little devnet SOL to pay refund fees.

**d. Start it**
```
npm start
```
The terminal prints what it checked: tokens, how many gift card brands Reloadly offers, and your
Reloadly sandbox balance. The first start looks up token addresses on Jupiter (about 25 seconds,
instant with a free `JUPITER_API_KEY`).

On devnet you pay with **SOL or USDC**. Memecoin swaps go through Jupiter, which only runs on
mainnet, so those show as "Mainnet only" in test mode.

If a brand doesn't show up, Reloadly's sandbox may name it differently. Create `data/catalog.json`
with the product IDs you want, for example `{ "Steam": 1234 }`, and restart.

---

## 3. Host it on Vercel (free plan)

Qift runs on Vercel as it is: `vercel.json` sends `/api/...` to `api/index.mjs` and serves `public/`.
Orders, sessions and the receipt key live in Upstash Redis, because Vercel keeps no files.

1. Put this folder in a GitHub repository and import it in Vercel (Framework Preset: **Other**)
2. In the Vercel project open **Storage** › **Upstash for Redis** › create a free database and connect it.
   That adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`
3. Add the settings from `.env.example` under **Settings** › **Environment Variables**, then redeploy
4. Open `https://your-project.vercel.app/api/health`, it should say `"ok":true` and `"store":"upstash"`

On Vercel each payment is checked and the card bought inside the request, and an order that stopped
half way (a closed tab) is picked up again the next time it's read. Demo mode can't run on Vercel.

## 4. Gift cards: Cryptorefills

In live mode Qift buys each card from Cryptorefills the moment the buyer's payment lands: it creates the order,
pays the exact USDC on Solana from the treasury (`TREASURY_SECRET`), waits for the code and seals it.
There's no balance to pre-fund. The price a buyer sees is Cryptorefills' price for the card, plus about $0.45
for the Solana account each payment opens, plus Qift's fee on the card value. Keep some USDC and about 0.1 SOL
in the treasury so refunds and payments never wait. Test mode uses a stand-in supplier with test codes.
Reloadly still works: set `SUPPLIER=reloadly` and its keys.

## 5. Going live (real money)

Set `QIFT_MODE=live` and `RELOADLY_ENV=live`, use your live Reloadly keys, and fund your Reloadly
balance. In live mode every token, SOL included, is swapped to USDC by Jupiter in the same transaction,
and the USDC lands in your treasury.

Before you do, please check:
- **Hosting:** the site must run on `https://`: Vercel (above) or any Node host. On your own server, keep the
  `data/` folder on persistent storage, it holds the orders and the receipt signing key
- **RPC:** use a free Helius or QuickNode endpoint in `SOLANA_RPC_URL`, the public one is rate limited
- **Rules:** selling gift cards for crypto can be regulated where you or your buyers are, and
  suppliers usually ask for business verification. This isn't legal advice
- Refunds are manual in live mode unless you set `AUTO_REFUND=1`

---

## Operator commands

Set `ADMIN_TOKEN` in `.env`, restart, then while the server runs (for the hosted site, also set
`ADMIN_URL=https://your-project.vercel.app` in your local `.env`):
```
npm run admin -- stats                 orders, fees earned, supplier balance
npm run admin -- orders refund_due     orders waiting for a refund
npm run admin -- refund <orderId>      send a refund from the treasury
npm run admin -- buyback 50 --dry      price a $50 $QIFT buyback from fees
npm run admin -- buyback 50            do it
```

---

## How a swap works

1. You pick a card. Qift prices it: card value + fee (1.5%, or less if you hold $QIFT)
2. Qift builds the transaction. SOL and USDC pay the treasury directly, other tokens go through
   Jupiter with the USDC output sent straight to the treasury
3. Your wallet signs it, Qift sends it and waits for Solana to confirm
4. Qift checks on-chain that the treasury really received enough, then orders the card from Reloadly
5. The code is sealed with ML-KEM-768 to a key only your wallet can recreate, and the plain code is
   thrown away. You get an ML-DSA-65 signed receipt
6. If the supplier fails after you paid, the payment goes back to your wallet

Your vault key comes from one wallet signature, so the same wallet opens your codes on any device.

## Tests

```
npm test
```
Runs the full flows (SOL, USDC, memecoin and pasted-token swaps, boxes, refunds, tampered and underpaid
payments, receipts) through the HTTP API in demo, test and live configurations, plus a run that works the
way Vercel does (separate instances, Upstash-style database). The post-quantum code is
also checked byte-for-byte against OpenSSL when Python's `cryptography` package is installed.

## Files

```
server.mjs              web server and API
lib/qift.mjs            orders, payments, fulfilment, refunds, receipts
lib/solana.mjs          transactions, addresses, signatures
lib/supplier.mjs        Reloadly client
lib/jupiter.mjs         Jupiter client
lib/pq/                 ML-KEM-768, ML-DSA-65 and SHA-3, used by the server and the browser
lib/sim/                the local chain, Jupiter and Reloadly used by demo mode
public/                 the website
scripts/admin.mjs       operator commands
api/index.mjs           the Vercel entry point
lib/app.mjs             the API routes, shared by server.mjs and Vercel
lib/store.mjs           storage: a local file, or Upstash Redis on Vercel
data/                   orders and keys on your own computer (created on first run, keep it private)
```
