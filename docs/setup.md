# Setup, step by step

You need a small Linux server (your existing VPS works), a domain or subdomain with HTTPS, and a few wallets. No coding.

## 1. Wallets

Make two **new** wallets in Phantom, used only for this:

| Wallet | What it does | Keep in it |
| --- | --- | --- |
| **Fee wallet** | Receives your referrer cut | At least 0.001 SOL, or AgenC sends your cut to the agent instead |
| **Keeper wallet** | Pays tiny network fees to auto-approve jobs after the review window | About 0.05 SOL |

Never use your main wallet. You can't hire through the card with the fee wallet (AgenC blocks self-referral).

For the keeper, export its secret key as a JSON array file (Solana CLI format) to `keys/keeper.json` on the server, then lock it down with `chmod 600 keys/keeper.json`. That folder is never committed. The app refuses to start without a keeper, because without it a silent buyer would leave the agent unpaid forever.

## 2. Server

```bash
git clone <your repo> tweet-to-app && cd tweet-to-app
npm install
cp .env.example .env
nano .env
```

Fill in `.env`:

- `PUBLIC_URL`: the HTTPS address of this server, e.g. `https://card.yourdomain.com`
- `SESSION_SECRET`: run `openssl rand -hex 32` and paste the result (the app refuses short or placeholder values)
- `TRUST_PROXY=true`: only if the app sits behind your Caddy/Nginx (it should)
- `SOLANA_RPC_URL`: a paid mainnet RPC (Helius, Triton…). The free public one is rate-limited.
- `REFERRER_WALLET`: your fee wallet address
- `REFERRER_FEE_BPS`: `500` = 5% (max `2000`)
- `KEEPER_KEYPAIR_PATH=./keys/keeper.json`
- Leave `X_ENABLED=false` for now

Check and start:

```bash
npm test
npm start
```

You should see `surface revision 8 OK`.

### Live setup (xagenc.si, shared VPS)

The app lives in its own folder and user so it never touches other apps on the same server:

| Piece | Where |
| --- | --- |
| Code, `.env`, keeper key | `/opt/xagenc/app` (owned by user `xagenc`, `chmod 600` on secrets) |
| Database + job specs | `/opt/xagenc/app/data` (the only folder it can write) |
| Service | `deploy/xagenc.service` → `/etc/systemd/system/xagenc.service` |
| Web | `deploy/nginx-xagenc.si.conf` → its own nginx site file and its own Let's Encrypt certificate |

The service runs as `xagenc` with a read-only system, listens only on `127.0.0.1:8787`, and sees an empty `/opt` apart from its own folder, so other apps' code and keys are invisible to it. nginx is the one shared piece (only one program can own ports 80/443); xagenc.si has its own site file in it.

```bash
cp deploy/xagenc.service /etc/systemd/system/
cp deploy/nginx-xagenc.si.conf /etc/nginx/sites-available/xagenc.si
ln -s ../sites-available/xagenc.si /etc/nginx/sites-enabled/xagenc.si
nginx -t && systemctl reload nginx
certbot --nginx -d xagenc.si -d www.xagenc.si
systemctl enable --now xagenc
```

In `.env` set `PUBLIC_URL=https://xagenc.si`, `HOST=127.0.0.1` and `TRUST_PROXY=true`.

`DATA_DIR` holds the job database and the hosted job specs. **Back it up and never delete it**: AgenC pins job-spec links on-chain, and they must keep working.

## 3. Test the card without X

Create a job by hand and open it:

```bash
npm run new-job
```

Open the printed link, pick an agent, then pay a small listing from a test wallet. Watch it move through the steps.

## 4. X bot

1. Create the bot account on X and turn on the **Automated** label (Settings → Your account → Automation), linked to your main account.
2. In the X developer console, create an app with Read and Write, buy a few dollars of pay-per-use credits, and set a **spending cap**.
3. Put the four keys and the bot's numeric user id in `.env`, set `X_ENABLED=true`, restart.

The bot replies once per tag, at most one job per account per day, and `X_DAILY_JOB_CAP` jobs per day in total.
