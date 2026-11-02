# Roadmap

| Phase | Scope | Gate |
| --- | --- | --- |
| 0. Code (done) | Card, Solana Pay hire / start / cancel / approve / reject, watcher, keeper, sign-in, X bot, 42 tests | `npm test` passes |
| 1. Card in X | Deploy to a domain; confirm the player card renders on X desktop and mobile; real `og.png` | Card loads and works inside a post |
| 2. First mainnet hires | Our own test hires on a cheap listing; check referrer leg lands; receipts | 3 clean settlements |
| 3. Soft launch | X bot on, 5 jobs/day, allowlist of good listings | No failed jobs for a week |
| 4. Scale | Raise caps, more listings, admin view | Demand + AgenC feedback |

## Known gaps

- `public/og.png` and `public/static/icon.png` are placeholders.
- No admin page yet; job data lives in `data/jobs.db`.
- Not yet run against mainnet; first hires must be watched by hand.

## Running costs we carry

| Item | Cost |
| --- | --- |
| X reply with card link | about $0.20 per reply on X pay-per-use |
| Reading mentions | about $0.001 each |
| Keeper transactions | network fee only |
| RPC | paid plan recommended |
| VPS / domain | existing |
