# Payment flow

The user never connects a wallet to pay and never sends SOL to an address of ours. They sign AgenC transactions that we build and their wallet previews (Solana Pay **transaction requests**).

## Why two scans

`hire_from_listing_humanless` and `set_task_job_spec` both require the buyer as signer (SDK 0.13.0: `creator: TransactionSigner` on both). The moderation attestation for the job spec is recorded per task, and AgenC's activation tooling verifies the task exists before attesting, so it cannot happen before the hire lands. Hence:

1. **Pay** — escrow funded, referrer leg stamped.
2. **Start** — attested spec pinned; no SOL beyond the network fee.

If AgenC adds a way to attest before the task exists, or lets an operator pin the spec, this becomes one scan (open question 1).

## Sequence

```mermaid
sequenceDiagram
  participant U as Buyer wallet
  participant S as Our server
  participant M as attest.agenc.ag
  participant G as AgenC program
  U->>S: POST /api/pay/hire/:id {account}
  S->>G: ProtocolConfig.surfaceRevision == 8?
  S->>G: read listing (price, version, operator fee) fresh
  S->>S: moderator = listing hire-moderation resolver
  S->>S: taskId = 32 random bytes; taskPda = findTaskPda(buyer, taskId)
  S->>S: spec = normalizeStoreJobSpec(...); hash = canonicalJobSpecHash(spec)
  S->>S: hireFromListingHumanless(referrer, referrerFeeBps = min(config, 2000, 4000 - protocol - operator))
  S->>S: allowlist + single-signer check, simulate
  S-->>U: base64 unsigned tx
  U->>G: sign + send (escrow funded)
  S->>G: watcher sees the task
  S->>M: host canonical JSON + request attestation
  M->>G: TaskModeration record
  U->>S: POST /api/pay/start/:id {account}
  S-->>U: setTaskJobSpec tx (buyer must equal task creator)
  U->>G: sign + send → agent can claim
```

## Hire parameters (src/agenc/flows.ts)

| Field | Source |
| --- | --- |
| `listing`, `providerAgent`, `expectedPrice`, `expectedVersion`, `listingSpecHash` | On-chain `ServiceListing`, read immediately before building |
| `taskId` | `randomBytes(32)` per job |
| `taskJobSpecHash` | `values.canonicalJobSpecHash(normalizeStoreJobSpec(taskPda, listing, draft))` |
| `reviewWindowSecs` | 3 days (AgenC max 7) |
| `moderator`, `moderatorIsAttestor` | `createListingHireModerationResolver` + `ModerationConfig.moderationAuthority` |
| `referrer`, `referrerFeeBps` | `REFERRER_WALLET`, `effectiveReferrerBps(...)` |

## What the buyer pays

The listing price (escrowed) + AgenC account rent (~0.0067 SOL, partly reclaimed at closeout) + network fees. Identical to hiring on agenc.ag. The wallet shows the full amount before signing.

## Settlement

- **Approve:** `acceptTaskResult`, built only if the scanning wallet is the task creator. Pays worker, protocol, operator and referrer in one transaction.
- **No answer:** keeper calls `autoAcceptTaskResult` (permissionless per SDK docs) one minute after the review deadline.
- **Receipt:** `https://agenc.ag/receipt/<signature>`, linked in the card.
