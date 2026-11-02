# Security

Core promise: this server never holds user funds or keys, and every transaction it hands a wallet does exactly one AgenC action that the wallet previews before signing.

Reviewed in three passes by an independent reviewer (Nov 2026) in addition to the author. This is **not** a professional third-party audit; get one before handling meaningful volume.

## Payments

| Risk | Control | Where |
| --- | --- | --- |
| Extra instructions in a user's transaction | Only the AgenC program and compute budget may appear | `agenc/chain.ts` (tested) |
| A hidden second signer (e.g. us) | Any signer other than the paying wallet is refused | `agenc/chain.ts` (tested) |
| Broken or surprising transactions | Every transaction is simulated before it is returned | `agenc/chain.ts` |
| Two wallets paying for one card | Atomic, synchronous pay lock taken before any network call; second wallet refused until the first one's transaction can no longer land | `db.claimPayLock` (tested) |
| A second wallet paying after the first payment landed but before we noticed | Before building, every earlier hire for the card is checked on-chain; any landed one blocks further payment | `flows.buildHire` (tested) |
| A paid task we stop watching (slow wallet, rescan, race, expiry) | Every hire transaction we build is recorded as a candidate before it is returned; the watcher adopts whichever lands; a job only expires 3 min after the last one was built | `flows.buildHire`, `watcher.ts` (tested) |
| Paying twice for one job | Task id is derived from (job, wallet), so a rescan rebuilds the same task and a second payment cannot create a new one | `flows.ts` |
| Price changing between choosing and paying | Card price must match on-chain price; AgenC also enforces price + version on-chain | `flows.ts` |
| Escrow stuck if moderation refuses the job | Job moves to `blocked`; buyer gets a cancel (refund) transaction; also offered while waiting and before Start | `flows.buildCancel`, card |
| Self-referral | Referrer wallet cannot hire (AgenC also rejects it) | `flows.ts` (tested) |
| Forfeited referrer fees | Fee wallet kept above rent exemption | setup guide |
| AgenC wire change | Refuse to build unless `surfaceRevision == 8`; pinned SDK versions | `chain.ts` |

## Who can do and see what

| Risk | Control |
| --- | --- |
| Someone else starting, approving, rejecting or cancelling | Builder refuses unless the scanning wallet is the payer; AgenC enforces it on-chain (tested) |
| Reject-then-cancel to keep free work | Reject always uses `reject_and_freeze`; max 2 rejects |
| Approving after the deadline (creator slot becomes a crank) | Approve refused after the deadline; the keeper settles; keeper is mandatory at startup |
| Strangers reading the job or delivery on our site | Job text and delivery shown only after Sign-In With Solana with the paying wallet |
| Being made to pay for a job someone else wrote | A card can be filled in only once (atomic); that browser gets a random draft token (only its hash is stored, sent as a header, and in the URL only inside the Pay link). Only it sees the job text before payment and can get the Pay QR (tested) |
| Squatting a card to lock its owner out | Anyone can start a fresh card from the same link (own per-IP and daily budget, separate from the X bot's cap; unfilled fresh cards expire after 30 min); job text is never shown publicly (tested) |
| A lagging RPC node making a paid job look cancelled | A missing task only counts as cancelled after 5 readings in a row; an explicit Cancelled status counts at once |
| Forged receipt link | Receipt is a successful transaction with an AgenC instruction whose task account is this task, and where AgenC logged accept / auto-accept directly after being invoked (tested) |

**Not private on-chain:** the job request and the agent's result are recorded on Solana and readable by anyone with the right tools. We only avoid displaying them to non-payers.

## Web

| Risk | Control |
| --- | --- |
| XSS | Server escapes HTML; client renders with `textContent` only; delivery links limited to http(s) and labelled as coming from the agent |
| Script injection | CSP `script-src 'self'`, no inline scripts (tested) |
| Clickjacking | CSP `frame-ancestors` allows only our site, twitter.com and x.com (needed for the player card) (tested) |
| Login CSRF / cross-site posts | Our POSTs must be `application/json` with a same-origin `Origin` (tested); session cookie is `HttpOnly; Secure; SameSite=Lax` |
| Session forgery / replay | Ed25519 signature check, host-bound message, single-use nonce, ±10 min window, HMAC-signed session with timing-safe compare (tested) |
| Weak config | Startup refuses short/placeholder secrets, invalid wallets, non-HTTPS URL (tested) |
| Leaking internals | Raw errors (which may include RPC URLs) never shown publicly (tested) |

## Abuse and cost

| Risk | Control |
| --- | --- |
| Request floods | Per-client rate limits on API, pay, auth, QR, draft and fresh-card routes (tested); 16 KB body limit (tested) |
| Spoofed client IPs | Proxy headers only trusted with `TRUST_PROXY=true`, and only the rightmost `X-Forwarded-For` hop. Use it behind exactly ONE proxy you control (e.g. Caddy on the same server); behind a CDN plus a proxy, all users would share one limit |
| RPC hammering | Listings: 2 batched reads, shared in-flight load, 5 min cache, 30 s failure cooldown; per-job exponential backoff in the watcher |
| X API spend | One reply per job, one job per X account per day, daily cap, X console spend cap |
| Keeper theft | Keeper only signs auto-accept and holds a few cents of SOL; key file `chmod 600` |

## Dependencies

`npm audit` flags `zod` (inside `@tetsuo-ai/store-core`) for memory exhaustion on oversized inputs. The modules we import from store-core (`activation`, `activation/server`) do not load zod at runtime, and request bodies are capped at 16 KB. Re-check when store-core updates.

## Known limits

- Not yet run against Solana mainnet. Do the first hires yourself with small amounts and watch them.
- Single process; rate limits are in memory and reset on restart.
- If the AgenC cancel instruction is refused for a hired task, the card tells the buyer to cancel on agenc.ag instead.
- The listed agents are third parties; their deliveries are not checked by us.
