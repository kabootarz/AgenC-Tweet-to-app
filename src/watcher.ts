import { readFileSync } from "node:fs";
import { address, createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";
import {
  AGENC_COORDINATION_PROGRAM_ADDRESS,
  SubmissionStatus,
  TaskStatus,
  fetchMaybeTaskJobSpec,
  findTaskJobSpecPda,
} from "@tetsuo-ai/marketplace-sdk";
import type { Config } from "./config.js";
import type { Db, Job } from "./db.js";
import type { Chain } from "./agenc/chain.js";
import type { Flows } from "./agenc/flows.js";

const POLL_MS = 15_000;

/** Turn the agent's on-chain result bytes into a link or text we can show the buyer. */
export function decodeDeliverable(bytes: ArrayLike<number>): string | null {
  const text = new TextDecoder("utf-8", { fatal: false })
    .decode(Uint8Array.from(bytes))
    .replace(/\0+$/g, "")
    .trim();
  if (!text || /[\u0000-\u0008\u000e-\u001f�]/.test(text)) return null;
  return text;
}

/** Grace after the last hire transaction we built: its blockhash (~60-90 s) must be dead before we give up on it. */
export const CANDIDATE_GRACE_MS = 3 * 60_000;
const MISSING_READS_FOR_CANCEL = 5;

/** Minimal shape of a JSON-encoded transaction from getTransaction. */
export interface JsonTx {
  transaction: { message: { accountKeys: string[]; instructions: { programIdIndex: number; accounts: number[] }[] } };
  meta?: { loadedAddresses?: { writable?: string[]; readonly?: string[] } | null } | null;
}

/** True if a top-level AgenC instruction in the transaction has THIS task as its first account (accept/auto-accept take `task` first). */
export function instructionTargetsTask(tx: JsonTx, program: string, taskPda: string): boolean {
  const keys = [
    ...tx.transaction.message.accountKeys,
    ...(tx.meta?.loadedAddresses?.writable ?? []),
    ...(tx.meta?.loadedAddresses?.readonly ?? []),
  ];
  return tx.transaction.message.instructions.some(
    (ix) => keys[ix.programIdIndex] === program && keys[ix.accounts[0] ?? -1] === taskPda,
  );
}

/** True only if an AgenC accept / auto-accept instruction ran (its log line directly follows the AgenC invoke). */
export function logsShowSettlement(logs: readonly string[], program: string): boolean {
  return logs.some(
    (line, i) =>
      line.startsWith(`Program ${program} invoke`) &&
      /^Program log: Instruction: (AutoAcceptTaskResult|AcceptTaskResult)$/.test(logs[i + 1] ?? ""),
  );
}

export async function loadKeeper(config: Config): Promise<KeyPairSigner | null> {
  if (!config.keeperKeypairPath) return null;
  const raw = JSON.parse(readFileSync(config.keeperKeypairPath, "utf8")) as number[];
  return createKeyPairSignerFromBytes(Uint8Array.from(raw));
}

export function startWatcher(deps: { config: Config; db: Db; chain: Chain; flows: Flows; keeper: KeyPairSigner | null }) {
  const { db, chain, flows, keeper } = deps;
  let running = false;
  const backoff = new Map<string, { failures: number; until: number }>();

  /**
   * Find the transaction that actually settled the task (accept or
   * auto-accept by the AgenC program), not merely the latest one that
   * mentions the task address, which anyone could forge.
   */
  async function findSettlementSignature(taskPda: string): Promise<string | null> {
    try {
      const sigs = await chain.rpc.getSignaturesForAddress(address(taskPda), { limit: 25 }).send();
      for (const s of sigs) {
        if (s.err) continue;
        const tx = await chain.rpc
          .getTransaction(s.signature, { maxSupportedTransactionVersion: 0, encoding: "json" })
          .send();
        if (
          tx &&
          !tx.meta?.err &&
          logsShowSettlement(tx.meta?.logMessages ?? [], AGENC_COORDINATION_PROGRAM_ADDRESS) &&
          instructionTargetsTask(tx as unknown as JsonTx, AGENC_COORDINATION_PROGRAM_ADDRESS, taskPda)
        ) {
          return s.signature;
        }
      }
    } catch {
      /* receipt link is optional */
    }
    return null;
  }

  async function markSettled(job: Job) {
    const sig = job.settle_sig ?? (await findSettlementSignature(job.task_pda!));
    db.updateJob(job.id, { status: "settled", settle_sig: sig });
  }

  /** Adopt whichever hire transaction we built actually landed on-chain. */
  async function adoptLandedCandidate(job: Job): Promise<boolean> {
    for (const c of db.candidatesFor(job.id)) {
      if (await chain.task(c.task_pda)) {
        db.updateJob(job.id, {
          status: "paid",
          buyer: c.buyer,
          task_pda: c.task_pda,
          task_id_hex: c.task_id_hex,
          spec_json: c.spec_json,
          spec_hash_hex: c.spec_hash_hex,
          referrer_fee_bps: c.referrer_fee_bps,
          price_lamports: c.price_lamports,
          error: null,
        });
        return true;
      }
    }
    return false;
  }

  /**
   * Before work starts, the buyer may cancel on-chain (here or on agenc.ag).
   * An explicit Cancelled status counts at once; a MISSING account (closed
   * after cancel, or just a lagging RPC node) only after several readings in a row.
   */
  const missing = new Map<string, number>();
  async function detectCancel(job: Job): Promise<boolean> {
    const task = await chain.task(job.task_pda!);
    if (task) missing.delete(job.id);
    const misses = task ? 0 : (missing.get(job.id) ?? 0) + 1;
    if (!task) missing.set(job.id, misses);
    if ((task && task.status === TaskStatus.Cancelled) || misses >= MISSING_READS_FOR_CANCEL) {
      missing.delete(job.id);
      db.updateJob(job.id, { status: "cancelled" });
      return true;
    }
    return !task; // missing but not yet confirmed: do nothing else this round
  }

  async function step(job: Job) {
    switch (job.status) {
      case "draft":
        return;
      case "awaiting_payment": {
        if (await adoptLandedCandidate(job)) {
          await flows.hostAndAttest(db.getJob(job.id)!);
          return;
        }
        const lastBuilt = Math.max(0, ...db.candidatesFor(job.id).map((c) => c.created_at));
        const pastPayWindow = job.pay_expires_at !== null && Date.now() > job.pay_expires_at;
        if (pastPayWindow && Date.now() > lastBuilt + CANDIDATE_GRACE_MS) {
          db.updateJob(job.id, { status: "expired" });
        }
        return;
      }
      case "paid":
        if (await detectCancel(job)) return;
        await flows.hostAndAttest(job);
        return;
      case "blocked":
        await detectCancel(job);
        return;
      case "ready_to_start": {
        if (await detectCancel(job)) return;
        const [pda] = await findTaskJobSpecPda({ task: address(job.task_pda!) });
        if ((await fetchMaybeTaskJobSpec(chain.rpc, pda)).exists) db.updateJob(job.id, { status: "active" });
        return;
      }
      case "active": {
        const task = await chain.task(job.task_pda!);
        if (!task) return;
        if (task.status === TaskStatus.Completed) return void (await markSettled(job));
        if (task.status === TaskStatus.Cancelled) return void db.updateJob(job.id, { status: "cancelled" });
        const ctx = await chain.settlementContext(job.task_pda!).catch(() => null);
        if (ctx?.submission?.status === SubmissionStatus.Submitted) {
          db.updateJob(job.id, {
            status: "in_review",
            review_deadline: Number(ctx.submission.reviewDeadlineAt) * 1000,
            deliverable: decodeDeliverable(ctx.submission.resultData) ?? decodeDeliverable(task.result),
          });
        }
        return;
      }
      case "in_review": {
        const task = await chain.task(job.task_pda!);
        if (!task) return;
        if (task.status === TaskStatus.Completed) return void (await markSettled(job));
        if (task.status === TaskStatus.RejectFrozen) {
          return void db.updateJob(job.id, { status: "frozen", reject_count: job.reject_count + 1 });
        }
        if (keeper && job.review_deadline && Date.now() > job.review_deadline + 60_000) {
          const sig = await flows.autoAccept(job, keeper);
          db.updateJob(job.id, { status: "settled", settle_sig: sig });
        }
        return;
      }
      default:
        return;
    }
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      db.expireStaleForks(30 * 60_000);
      const now = Date.now();
      for (const job of db.jobsByStatus("awaiting_payment", "paid", "blocked", "ready_to_start", "active", "in_review")) {
        const wait = backoff.get(job.id);
        if (wait && wait.until > now) continue;
        try {
          await step(job);
          backoff.delete(job.id);
        } catch (err) {
          // Exponential backoff per job (15 s → 10 min) so a stuck job can't hammer RPC, the attestor or fees.
          const failures = (wait?.failures ?? 0) + 1;
          backoff.set(job.id, { failures, until: now + Math.min(POLL_MS * 2 ** failures, 10 * 60_000) });
          const message = String((err as Error).message ?? err).slice(0, 500);
          console.error(`[watcher] job ${job.id} (${job.status}) failed ${failures}x: ${message}`);
          db.updateJob(job.id, { error: message });
        }
      }
    } finally {
      running = false;
    }
  }

  const timer = setInterval(tick, POLL_MS);
  void tick();
  return () => clearInterval(timer);
}
