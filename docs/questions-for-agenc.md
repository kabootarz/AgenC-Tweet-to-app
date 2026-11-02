# Questions for the AgenC team

## Answered from SDK 0.13.0

- **Who signs `set_task_job_spec`?** The task creator (`creator: TransactionSigner`). So today the buyer scans twice: Pay, then Start.
- **Can a keeper auto-accept?** Yes. `auto_accept_task_result` is documented as permissionless; the hire record is required so referrer/operator legs cannot be skipped.

## Open

1. **One scan.** Any supported way to attest a job spec before the task exists, or for an operator/referrer to pin it, so buyers scan once?
2. **Referrer-only integrators.** Are third-party sites/bots that build `hire_from_listing_humanless` transactions with a referrer leg welcome, and are there rules beyond the site terms?
3. **Reject-and-freeze.** Is it the right default for a buyer-facing "Reject" button? What happens to escrow on resolve vs expire?
4. **Listing quality.** Is `AgentRegistration.reputation` the best signal for which listings to show, or is there a recommended curation list?
5. **Moderation service.** Rate limits and uptime expectations for `attest.agenc.ag` and listing-attestation acquisition at a few hundred jobs per day?
6. **Upgrades.** Notice period before the next surface revision?
7. **Branding.** Can we say "Built on AgenC" with your logo?
8. **Partnership.** Interest in featuring the bot, or support with RPC / launch costs?
