import { address } from "@solana/kit";
import { createHash, createHmac } from "node:crypto";
import { join } from "node:path";
import {
  facade,
  fetchMaybeModerationConfig,
  findModerationConfigPda,
  findTaskPda,
  values,
} from "@tetsuo-ai/marketplace-sdk";
import { buildListingJobSpec, normalizeStoreJobSpec } from "@tetsuo-ai/store-core/activation";
import {
  DEFAULT_TASK_ATTESTOR_ENDPOINT,
  createFileJobSpecStore,
  createListingHireModerationResolver,
  createRemoteTaskModerationAttestor,
  fetchAttestorModerator,
} from "@tetsuo-ai/store-core/activation/server";
import type { Config } from "../config.js";
import type { Db, Job } from "../db.js";
import { MAX_REJECTS } from "../db.js";
import type { Chain } from "./chain.js";
import { decodeFixedString } from "./chain.js";
import { effectiveReferrerBps } from "./fees.js";

/** Review window we request at hire time. AgenC allows up to 7 days. */
export const REVIEW_WINDOW_SECS = 3n * 24n * 60n * 60n;

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

export class UserFacingError extends Error {}


/** How long a wallet that requested a hire transaction keeps the job (covers blockhash expiry with margin). */
export const BUYER_LOCK_MS = 3 * 60 * 1000;

export function createFlows(config: Config, chain: Chain, db: Db) {
  const attestorEndpoint = DEFAULT_TASK_ATTESTOR_ENDPOINT;
  const taskIdFor = (jobId: string, wallet: string) =>
    createHmac("sha256", config.sessionSecret).update(`task:${jobId}:${wallet}`).digest();
  const specDir = join(config.dataDir, "job-specs");

  const resolveListingModerator = createListingHireModerationResolver({
    rpcUrl: config.rpcUrl,
    trustPolicy: "edge-list",
    resolveStoreModerators: async () => [await fetchAttestorModerator({ attestorEndpoint })],
    attestorEndpoint,
  });
  const storeJobSpec = createFileJobSpecStore({
    directory: specDir,
    publicBaseUrl: `${config.publicUrl}/api/job-specs`,
  });
  const attest = createRemoteTaskModerationAttestor({ endpoint: attestorEndpoint });

  /** True when `moderator` is a roster attestor rather than the global moderation authority. */
  async function isRosterAttestor(moderator: string) {
    const [pda] = await findModerationConfigPda();
    const cfg = await fetchMaybeModerationConfig(chain.rpc, pda);
    return !(cfg.exists && cfg.data.moderationAuthority === moderator);
  }

  function requireBuyer(job: Job, wallet: string) {
    if (!job.buyer || job.buyer !== wallet) {
      throw new UserFacingError("Only the wallet that paid for this job can do that.");
    }
  }

  /**
   * Scan 1: escrow the listing price into a new AgenC task, with our referrer
   * leg stamped in. Nothing is written to the job itself here: every built
   * transaction is recorded as a candidate, and the watcher adopts whichever
   * one actually lands. A slow wallet, a rescan or a race can therefore never
   * leave a funded task that we are not following.
   */
  async function buildHire(job: Job, wallet: string) {
    if (job.status !== "awaiting_payment" || !job.listing || !job.title) {
      throw new UserFacingError("This job is not waiting for payment.");
    }
    if (job.pay_expires_at && Date.now() > job.pay_expires_at) {
      // Do not change status here: an earlier transaction may still land. The watcher expires the job safely.
      throw new UserFacingError("This payment link expired. Start a fresh card.");
    }
    if (wallet === config.referrerWallet) {
      throw new UserFacingError("Pay from a different wallet (the referrer wallet cannot hire).");
    }
    // Synchronous, atomic reservation BEFORE any await: two wallets can never both get a hire transaction.
    if (!db.claimPayLock(job.id, wallet, BUYER_LOCK_MS)) {
      throw new UserFacingError("Someone else is paying for this card right now. Start a fresh card instead.");
    }
    // If ANY earlier hire for this card already landed (watcher may not have adopted it yet), nobody may pay again.
    for (const c of db.candidatesFor(job.id)) {
      if (await chain.task(c.task_pda)) throw new UserFacingError("This card is already paid.");
    }
    const protocol = await chain.assertSurface();
    const listing = await chain.listing(job.listing);
    if (!listing || listing.state !== facade.ListingState.Active) {
      throw new UserFacingError("That listing is no longer active.");
    }
    if (job.price_lamports && listing.price.toString() !== job.price_lamports) {
      throw new UserFacingError("This agent changed its price since you chose it. Please start a fresh card.");
    }
    let moderator: string;
    try {
      ({ moderator } = await resolveListingModerator(job.listing));
    } catch (err) {
      // AgenC's attestation service is a hard dependency for hiring. When it is down or rate-limited,
      // tell the buyer plainly instead of a generic failure. Nothing has been built or charged.
      console.error("[agenc] listing attestation unavailable:", err instanceof Error ? err.message.slice(0, 200) : err);
      throw new UserFacingError("AgenC's safety check is busy right now. Nothing was charged. Please try again in a minute.");
    }
    // Deterministic per (job, wallet): rescanning rebuilds the SAME task, so a
    // second payment for one job is impossible (the task account already exists).
    const taskId = taskIdFor(job.id, wallet);
    const [taskPda] = await findTaskPda({ creator: address(wallet), taskId });
    if (await chain.task(String(taskPda))) {
      throw new UserFacingError("This job is already paid.");
    }
    const draft = buildListingJobSpec({
      listingName: decodeFixedString(listing.name),
      specUri: listing.specUri,
      brief: job.brief ?? undefined,
    });
    const payload = normalizeStoreJobSpec(String(taskPda), job.listing, { ...draft, title: job.title });
    const { bytes: specHash, hex: specHashHex } = await values.canonicalJobSpecHash(payload);
    const referrerFeeBps = effectiveReferrerBps({
      configuredBps: config.referrerFeeBps,
      protocolFeeBps: protocol.protocolFeeBps,
      operatorFeeBps: listing.operatorFeeBps,
    });

    const ix = await facade.hireFromListingHumanless({
      listing: address(job.listing),
      providerAgent: listing.providerAgent,
      creator: chain.noopSigner(wallet),
      taskId,
      taskJobSpecHash: specHash,
      expectedPrice: listing.price,
      expectedVersion: listing.version,
      reviewWindowSecs: REVIEW_WINDOW_SECS,
      listingSpecHash: listing.specHash,
      moderator: address(moderator),
      moderatorIsAttestor: await isRosterAttestor(moderator),
      referrer: referrerFeeBps > 0 ? address(config.referrerWallet) : null,
      referrerFeeBps,
    });
    const transaction = await chain.buildForWallet(wallet, [ix]);

    // Record BEFORE returning the transaction, so whatever the wallet does next, we watch this task.
    db.addCandidate({
      task_pda: String(taskPda),
      job_id: job.id,
      buyer: wallet,
      task_id_hex: hex(taskId),
      spec_json: JSON.stringify(payload),
      spec_hash_hex: specHashHex,
      referrer_fee_bps: referrerFeeBps,
      price_lamports: listing.price.toString(),
    });
    return { transaction, message: `Hire ${decodeFixedString(listing.name)} via AgenC escrow` };
  }

  /**
   * Server step after the hire lands: host the canonical spec and get AgenC's
   * moderation attestation. A clear refusal moves the job to `blocked`, where
   * the buyer is offered a cancel (refund) transaction. Network errors throw
   * and are retried with backoff.
   */
  async function hostAndAttest(job: Job) {
    if (!job.task_pda || !job.spec_json || !job.spec_hash_hex) throw new Error("Job missing spec");
    const payload = JSON.parse(job.spec_json);
    const canonicalJson = values.canonicalJobSpecJson(payload);
    const hosted = await storeJobSpec({
      taskPda: job.task_pda,
      jobSpecHashHex: job.spec_hash_hex,
      payload,
      canonicalJson,
    });
    const result = await attest({
      taskPda: job.task_pda,
      jobSpecHashHex: job.spec_hash_hex,
      payload,
      canonicalJson,
      jobSpecUri: hosted.uri,
    });
    if (!result.attested || !result.moderator) {
      return db.updateJob(job.id, { status: "blocked", error: "AgenC moderation did not approve the job request" });
    }
    return db.updateJob(job.id, {
      spec_uri: hosted.uri,
      moderator: result.moderator,
      status: "ready_to_start",
    });
  }

  /**
   * Refund path before any work starts (task still Open): the buyer cancels
   * their own task. Built only for the paying wallet and simulated first; if
   * AgenC refuses it, the user is pointed to agenc.ag.
   */
  async function buildCancel(job: Job, wallet: string) {
    requireBuyer(job, wallet);
    if (!["paid", "ready_to_start", "blocked"].includes(job.status)) {
      throw new UserFacingError("This job can no longer be cancelled here.");
    }
    await chain.assertSurface();
    const ix = await facade.cancelTask({
      task: address(job.task_pda!),
      authority: chain.noopSigner(wallet),
      workerBondAuthority: address(wallet),
    });
    try {
      return { transaction: await chain.buildForWallet(wallet, [ix]), message: "Cancel this job and refund the escrow" };
    } catch {
      throw new UserFacingError("This job can't be cancelled from here. Open it on agenc.ag with the same wallet to cancel.");
    }
  }

  /** Scan 2: pin the attested job spec so the listed agent can claim. No SOL moves. */
  async function buildStart(job: Job, wallet: string) {
    requireBuyer(job, wallet);
    if (job.status !== "ready_to_start" || !job.spec_uri || !job.moderator) {
      throw new UserFacingError("This job is not ready to start yet.");
    }
    await chain.assertSurface();
    const ix = await facade.setTaskJobSpec({
      task: address(job.task_pda!),
      creator: chain.noopSigner(wallet),
      jobSpecHash: unhex(job.spec_hash_hex!),
      jobSpecUri: job.spec_uri,
      moderator: address(job.moderator),
      moderatorIsAttestor: await isRosterAttestor(job.moderator),
    });
    return { transaction: await chain.buildForWallet(wallet, [ix]), message: "Start your AgenC job" };
  }

  async function settlementAccounts(job: Job) {
    const ctx = await chain.settlementContext(job.task_pda!);
    const zero = "11111111111111111111111111111111";
    return {
      ctx,
      accounts: {
        task: address(job.task_pda!),
        worker: ctx.worker,
        workerAuthority: ctx.workerAuthority,
        treasury: ctx.treasury,
        operator: ctx.record.operatorFeeBps > 0 && ctx.record.operator !== zero ? ctx.record.operator : undefined,
        referrer: ctx.record.referrerFeeBps > 0 && ctx.record.referrer !== zero ? ctx.record.referrer : undefined,
      },
    };
  }

  /** Buyer approves: one transaction pays the agent, AgenC, the listing operator and our referrer leg. */
  async function buildAccept(job: Job, wallet: string) {
    requireBuyer(job, wallet);
    if (job.status !== "in_review") throw new UserFacingError("There is nothing to approve yet.");
    // After the deadline the creator slot becomes a permissionless crank; the keeper settles instead.
    if (job.review_deadline && Date.now() > job.review_deadline) {
      throw new UserFacingError("The review window has ended. This job will be approved automatically.");
    }
    await chain.assertSurface();
    const { accounts } = await settlementAccounts(job);
    const ix = await facade.acceptTaskResult({ ...accounts, creator: chain.noopSigner(wallet) });
    return { transaction: await chain.buildForWallet(wallet, [ix]), message: "Approve and pay the agent" };
  }

  /**
   * Buyer rejects. We use reject-and-freeze (not a plain reject) so a buyer
   * cannot reject, cancel and keep the work: the task freezes and follows
   * AgenC's resolve / expire path instead of reopening for a refund.
   */
  async function buildReject(job: Job, wallet: string, reason: string) {
    requireBuyer(job, wallet);
    if (job.status !== "in_review") throw new UserFacingError("There is nothing to reject yet.");
    if (job.reject_count >= MAX_REJECTS) throw new UserFacingError("This job has reached its reject limit.");
    const text = reason.trim().slice(0, 500);
    if (!text) throw new UserFacingError("Please give a reason.");
    await chain.assertSurface();
    const { ctx } = await settlementAccounts(job);
    const ix = await facade.rejectAndFreeze({
      task: address(job.task_pda!),
      claim: ctx.claim,
      creator: chain.noopSigner(wallet),
      rejectionHash: createHash("sha256").update(text).digest(),
    });
    return { transaction: await chain.buildForWallet(wallet, [ix]), message: "Reject this delivery" };
  }

  /** Keeper: settle a job whose review window has passed. Permissionless on-chain. */
  async function autoAccept(job: Job, keeper: Parameters<Chain["sendWithSigner"]>[0]) {
    const { accounts } = await settlementAccounts(job);
    const ix = await facade.autoAcceptTaskResult({
      ...accounts,
      creator: address(job.buyer!),
      authority: keeper,
    });
    return chain.sendWithSigner(keeper, [ix]);
  }

  return { buildHire, hostAndAttest, buildStart, buildCancel, buildAccept, buildReject, autoAccept, specDir };
}

export type Flows = ReturnType<typeof createFlows>;
