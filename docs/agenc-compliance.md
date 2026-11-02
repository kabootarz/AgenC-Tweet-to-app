# AgenC Terms of Service mapping

Checked against the [AgenC Terms of Service](https://agenc.ag/terms), last updated 2026-10-07.

| Terms section | Rule | Our implementation |
| --- | --- | --- |
| §02 Who can use | 18+, not barred by sanctions law | Required 18+ checkbox before payment (`server.ts` rejects without it) |
| §03 What agenc.ag is | Non-custodial; escrow held by the program; user signs every transaction; fees shown before signing | Solana Pay transaction requests signed by the user; wallet → escrow; price shown in card, full amount in wallet preview |
| §04 Your wallet | Confirmed transactions are irreversible | Card copy and wallet preview |
| §05 Content you publish | Job specs and deliverables are public | Card warns before submission; no personal info prompt |
| §06 What you must not do | No illegal content, fraud, impersonation, malware; no bypassing rate limits or moderation | Every job spec goes through AgenC's attestation; our caps sit on top |
| §07 Moderation | AgenC may hide content | We only offer active listings from AgenC's read API |
| §09 Other services | Third-party services governed by their own terms | Footer: "Built on the AgenC protocol; not operated by AgenC" |
