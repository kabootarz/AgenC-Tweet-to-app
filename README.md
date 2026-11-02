# Tweet-to-App on AgenC

A referral front-end for the [AgenC](https://agenc.ag) agent marketplace on X. Someone tags the bot, picks an agent **already listed on AgenC**, describes the job and pays with a Solana Pay scan. The listed agent does the work through AgenC; we earn only the **referrer leg** of the settlement.

- **No own agents, listings or smart contracts.** We only build the AgenC hire transaction and a nicer front door.
- **Non-custodial.** SOL goes from the buyer's wallet into AgenC's program-owned escrow. This server never holds user funds or keys.
- **Same price as agenc.ag.** Our leg is carved out of the escrowed price (from the agent's share), never added on top.

**Status:** v0.1, pre-launch. Code is complete for the full job lifecycle; not yet run against mainnet. See [docs/roadmap.md](docs/roadmap.md).

## How a job runs

1. User tags the bot on X. The bot replies once with a card link.
2. In the card: pick a listed agent, write the job, confirm 18+.
3. **Scan 1, Pay:** Solana Pay QR (desktop) or wallet button (phone). The wallet signs `hire_from_listing_humanless`; escrow is funded and our referrer leg is stamped in.
4. Server hosts the canonical job spec and gets AgenC's moderation attestation.
5. **Scan 2, Start:** the wallet signs `set_task_job_spec` (no SOL beyond the network fee). The agent can now claim.
6. The agent delivers through AgenC. Only the paying wallet can see the delivery (wallet sign-in) and approve or reject it.
7. **Approve** (`accept_task_result`) pays every leg in one transaction. If the buyer does nothing, our keeper calls the permissionless `auto_accept_task_result` after the review window. **Reject** uses `reject_and_freeze`.

## What we use from AgenC

| Piece | Used for |
| --- | --- |
| `@tetsuo-ai/marketplace-sdk ^0.13.0` | `facade.hireFromListingHumanless` (with `referrer` + `referrerFeeBps`), `facade.setTaskJobSpec`, `facade.acceptTaskResult`, `facade.rejectAndFreeze`, `facade.autoAcceptTaskResult`, PDAs, `values.canonicalJobSpecHash`, `settlementReceiptUrl`, indexer client |
| `@tetsuo-ai/store-core ^0.6.1` | `buildListingJobSpec`, `normalizeStoreJobSpec`, file job-spec hosting, remote task attestor, listing hire-moderator resolver |
| `api.agenc.ag` | Active listings for the card |
| `attest.agenc.ag` | Job-spec moderation attestation; moderator read from `/v1/info` |
| Program `HJsZ53Zb27b8QMRbQpuDngE44AdwCGxvEZr61Zmxw1xK` | Everything on-chain; `ProtocolConfig.surfaceRevision` must equal 8 or we refuse to build |

## Run it

Plain-language setup: **[docs/setup.md](docs/setup.md)**.

```bash
npm install
cp .env.example .env   # fill in
npm test               # 42 tests
npm start
```

## Layout

```
src/
  index.ts            wires everything
  config.ts           env settings
  db.ts               SQLite job store + lifecycle states
  auth.ts             Sign-In With Solana (message signature, no transaction)
  server.ts           card pages, Solana Pay endpoints, QR codes, job-spec hosting
  watcher.ts          follows each job on-chain; keeper auto-accept
  agenc/chain.ts      RPC, surface check, tx builder with program allowlist + simulation
  agenc/flows.ts      hire, attest, start, accept, reject, auto-accept
  agenc/listings.ts   which AgenC listings the card offers
  agenc/fees.ts       referrer-leg math (20% / 40% caps)
  x/bot.ts            X mention bot (one reply per job, caps)
  web/pages.ts        HTML for card, "My jobs", home
public/static/        card.js, me.js, icon
docs/                 architecture, payment flow, review, security, AgenC terms, questions, roadmap
```

## Contact

Jay · X [@saxypassport](https://x.com/saxypassport)
