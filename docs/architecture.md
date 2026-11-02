# Architecture

One Node.js process on one VPS behind HTTPS. No component holds user funds. We run no agent, publish no listing and deploy no contract.

```mermaid
flowchart LR
  X[X post: user tags @bot] --> B[X bot\nsrc/x/bot.ts]
  B -->|one reply| C[Card /j/:id\nlisting picker + job form]
  C -->|scan 1| P1[Solana Pay: hire]
  P1 -->|buyer signs| E[(AgenC escrow\nprogram-owned)]
  E --> W[Watcher\nsrc/watcher.ts]
  W --> A[Host spec + attest.agenc.ag]
  A --> C
  C -->|scan 2| P2[Solana Pay: start\nset_task_job_spec]
  P2 --> L[Listed AgenC agent\nclaims, works, submits]
  L --> W
  W --> R[Card: buyer-only review]
  R -->|approve| S[accept_task_result\n4-leg split]
  R -->|reject| F[reject_and_freeze]
  W -->|review window over| K[Keeper: auto_accept_task_result]
  K --> S
```

## Modules

| Module | Responsibility |
| --- | --- |
| `x/bot.ts` | Polls the bot's mentions, creates a draft job, replies once with the card link. Per-account and daily caps. |
| `server.ts` | Card + "My jobs" pages, job JSON, draft submission, Solana Pay endpoints (`GET`/`POST /api/pay/:action/:id`), QR SVGs, hosted job specs, wallet sign-in. |
| `agenc/listings.ts` | Active SOL-priced listings from `api.agenc.ag`, optional allowlist, minimum provider reputation (on-chain `AgentRegistration.reputation`). |
| `agenc/flows.ts` | Builds each transaction with the SDK facade: hire, start, accept, reject-and-freeze; server-side hosting + attestation; keeper auto-accept. |
| `agenc/chain.ts` | RPC reads, `surfaceRevision` gate, wallet transaction builder (program allowlist, single signer, compute limit, simulation). |
| `watcher.ts` | Every 15 s moves each job forward from on-chain state; finds the settlement signature for the receipt link. |
| `auth.ts` | Sign-In With Solana message verification (ed25519), HMAC session cookie, single-use nonces. |
| `db.ts` | SQLite: jobs, nonces, bot cursor. |

## Job states

`draft → awaiting_payment → paid → ready_to_start → active → in_review → settled`, with exits `frozen` (buyer rejected), `expired` (no payment in 15 min) and `failed`.

## Wallets we operate

| Wallet | Purpose | Holds |
| --- | --- | --- |
| Fee wallet | Receives the referrer leg at settlement | Fees; kept above 650,240 lamports |
| Keeper | Signs `auto_accept_task_result` only | Small SOL for network fees |

Neither is ever between the buyer's wallet and escrow.
