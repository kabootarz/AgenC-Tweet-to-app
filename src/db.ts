import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

/**
 * Job lifecycle (mirrors the on-chain task, plus our own pre-payment steps):
 *
 * draft            bot replied with a card; user has not chosen a listing yet
 * awaiting_payment listing + job chosen; pay QR shown (expires after PAY_TTL_MS)
 * paid             hire transaction confirmed on-chain (escrow funded)
 * ready_to_start   job spec hosted + attested; buyer must scan "Start job"
 * active           set_task_job_spec confirmed; the listed agent can claim
 * in_review        agent submitted; buyer can approve / reject until the deadline
 * settled          accepted or auto-accepted; all fee legs paid
 * frozen           buyer used reject-and-freeze; AgenC dispute/expiry path applies
 * blocked          AgenC moderation declined the job spec after payment; buyer can cancel for a refund
 * cancelled        buyer cancelled the task on-chain (escrow refunded)
 * expired          payment window passed without a hire
 * failed           something went wrong; see `error`
 */
export type JobStatus =
  | "draft"
  | "awaiting_payment"
  | "paid"
  | "ready_to_start"
  | "active"
  | "in_review"
  | "settled"
  | "frozen"
  | "blocked"
  | "cancelled"
  | "expired"
  | "failed";

export interface Job {
  id: string;
  status: JobStatus;
  x_tweet_id: string | null;
  x_author_id: string | null;
  x_author_handle: string | null;
  listing: string | null;
  listing_name: string | null;
  price_lamports: string | null;
  title: string | null;
  brief: string | null;
  buyer: string | null;
  task_id_hex: string | null;
  task_pda: string | null;
  spec_hash_hex: string | null;
  spec_json: string | null;
  spec_uri: string | null;
  moderator: string | null;
  referrer_fee_bps: number | null;
  review_deadline: number | null;
  deliverable: string | null;
  reject_count: number;
  hire_sig: string | null;
  activate_sig: string | null;
  settle_sig: string | null;
  error: string | null;
  pay_expires_at: number | null;
  pay_lock_wallet: string | null;
  pay_lock_at: number | null;
  draft_token_hash: string | null;
  created_at: number;
  updated_at: number;
}

export const PAY_TTL_MS = 15 * 60 * 1000;
export const MAX_REJECTS = 2;

/** A hire transaction we handed to a wallet. Any of them may land; the watcher checks all. */
export interface Candidate {
  task_pda: string;
  job_id: string;
  buyer: string;
  task_id_hex: string;
  spec_json: string;
  spec_hash_hex: string;
  referrer_fee_bps: number;
  price_lamports: string;
  created_at: number;
}

export type Db = ReturnType<typeof openDb>;

export function openDb(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(join(dataDir, "jobs.db"));
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      x_tweet_id TEXT UNIQUE,
      x_author_id TEXT,
      x_author_handle TEXT,
      listing TEXT,
      listing_name TEXT,
      price_lamports TEXT,
      title TEXT,
      brief TEXT,
      buyer TEXT,
      task_id_hex TEXT,
      task_pda TEXT UNIQUE,
      spec_hash_hex TEXT,
      spec_json TEXT,
      spec_uri TEXT,
      moderator TEXT,
      referrer_fee_bps INTEGER,
      review_deadline INTEGER,
      deliverable TEXT,
      reject_count INTEGER NOT NULL DEFAULT 0,
      hire_sig TEXT,
      activate_sig TEXT,
      settle_sig TEXT,
      error TEXT,
      pay_expires_at INTEGER,
      pay_lock_wallet TEXT,
      pay_lock_at INTEGER,
      draft_token_hash TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
    CREATE INDEX IF NOT EXISTS jobs_buyer ON jobs(buyer);
    CREATE TABLE IF NOT EXISTS candidates (
      task_pda TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      buyer TEXT NOT NULL,
      task_id_hex TEXT NOT NULL,
      spec_json TEXT NOT NULL,
      spec_hash_hex TEXT NOT NULL,
      referrer_fee_bps INTEGER NOT NULL,
      price_lamports TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS candidates_job ON candidates(job_id);
    CREATE TABLE IF NOT EXISTS nonces (
      nonce TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );
  `);

  const get = db.prepare<[string], Job>("SELECT * FROM jobs WHERE id = ?");

  return {
    raw: db,
    newJobId(): string {
      return randomBytes(9).toString("base64url");
    },
    createJob(fields: Partial<Job> & { id: string }): Job {
      const now = Date.now();
      db.prepare(
        `INSERT INTO jobs (id, status, x_tweet_id, x_author_id, x_author_handle, created_at, updated_at)
         VALUES (@id, @status, @x_tweet_id, @x_author_id, @x_author_handle, @now, @now)`,
      ).run({
        id: fields.id,
        status: fields.status ?? "draft",
        x_tweet_id: fields.x_tweet_id ?? null,
        x_author_id: fields.x_author_id ?? null,
        x_author_handle: fields.x_author_handle ?? null,
        now,
      });
      return get.get(fields.id)!;
    },
    getJob(id: string): Job | undefined {
      return get.get(id);
    },
    getJobByTweet(tweetId: string): Job | undefined {
      return db.prepare<[string], Job>("SELECT * FROM jobs WHERE x_tweet_id = ?").get(tweetId);
    },
    updateJob(id: string, fields: Partial<Omit<Job, "id" | "created_at">>): Job {
      const keys = Object.keys(fields);
      if (keys.length) {
        const sets = keys.map((k) => `${k} = @${k}`).join(", ");
        db.prepare(`UPDATE jobs SET ${sets}, updated_at = @__now WHERE id = @__id`).run({
          ...fields,
          __now: Date.now(),
          __id: id,
        });
      }
      return get.get(id)!;
    },
    /**
     * Atomically reserve the job's payment for one wallet. better-sqlite3 is
     * synchronous, so this check-and-set cannot interleave with another request.
     * The same wallet may renew; another wallet only after the lock lapses.
     */
    /** Fill in a draft card exactly once (atomic); a second, racing submission gets `false`. */
    fillDraft(jobId: string, f: { listing: string; listing_name: string; price_lamports: string; title: string; brief: string | null; pay_expires_at: number; draft_token_hash: string }): boolean {
      const r = db
        .prepare(
          `UPDATE jobs SET status = 'awaiting_payment', listing = @listing, listing_name = @listing_name,
             price_lamports = @price_lamports, title = @title, brief = @brief, pay_expires_at = @pay_expires_at,
             draft_token_hash = @draft_token_hash, updated_at = @now
           WHERE id = @jobId AND status = 'draft'`,
        )
        .run({ ...f, jobId, now: Date.now() });
      return r.changes === 1;
    },
    /** Unfilled "fresh cards" expire after 30 minutes so they stop counting against the daily budget. */
    expireStaleForks(maxAgeMs: number) {
      db.prepare("UPDATE jobs SET status = 'expired', updated_at = ? WHERE x_tweet_id IS NULL AND status = 'draft' AND created_at < ?").run(
        Date.now(),
        Date.now() - maxAgeMs,
      );
    },
    claimPayLock(jobId: string, wallet: string, lockMs: number): boolean {
      const now = Date.now();
      const r = db
        .prepare(
          `UPDATE jobs SET pay_lock_wallet = @wallet, pay_lock_at = @now, updated_at = @now
           WHERE id = @jobId AND status = 'awaiting_payment'
             AND (pay_lock_wallet IS NULL OR pay_lock_wallet = @wallet OR pay_lock_at < @cutoff)`,
        )
        .run({ jobId, wallet, now, cutoff: now - lockMs });
      return r.changes === 1;
    },
    addCandidate(c: Omit<Candidate, "created_at">) {
      db.prepare(
        `INSERT INTO candidates (task_pda, job_id, buyer, task_id_hex, spec_json, spec_hash_hex, referrer_fee_bps, price_lamports, created_at)
         VALUES (@task_pda, @job_id, @buyer, @task_id_hex, @spec_json, @spec_hash_hex, @referrer_fee_bps, @price_lamports, @created_at)
         ON CONFLICT(task_pda) DO UPDATE SET created_at = excluded.created_at`,
      ).run({ ...c, created_at: Date.now() });
    },
    candidatesFor(jobId: string): Candidate[] {
      return db
        .prepare<[string], Candidate>("SELECT * FROM candidates WHERE job_id = ? ORDER BY created_at ASC")
        .all(jobId);
    },
    jobsByStatus(...statuses: JobStatus[]): Job[] {
      const marks = statuses.map(() => "?").join(",");
      return db.prepare<JobStatus[], Job>(`SELECT * FROM jobs WHERE status IN (${marks})`).all(...statuses);
    },
    jobsForBuyer(buyer: string): Job[] {
      return db
        .prepare<[string], Job>("SELECT * FROM jobs WHERE buyer = ? ORDER BY created_at DESC LIMIT 100")
        .all(buyer);
    },
    countJobsSince(ms: number): number {
      return (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE created_at >= ?").get(ms) as { n: number }).n;
    },
    countBotJobsSince(ms: number): number {
      return (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE x_tweet_id IS NOT NULL AND created_at >= ?").get(ms) as { n: number }).n;
    },
    countForksSince(ms: number): number {
      return (
        db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE x_tweet_id IS NULL AND status != 'expired' AND created_at >= ?").get(ms) as { n: number }
      ).n;
    },
    countAuthorJobsSince(authorId: string, ms: number): number {
      return (
        db
          .prepare("SELECT COUNT(*) AS n FROM jobs WHERE x_author_id = ? AND x_tweet_id IS NOT NULL AND created_at >= ?")
          .get(authorId, ms) as { n: number }
      ).n;
    },
    addNonce(nonce: string) {
      db.prepare("INSERT INTO nonces (nonce, created_at) VALUES (?, ?)").run(nonce, Date.now());
      db.prepare("DELETE FROM nonces WHERE created_at < ?").run(Date.now() - 10 * 60 * 1000);
    },
    consumeNonce(nonce: string): boolean {
      const r = db
        .prepare("DELETE FROM nonces WHERE nonce = ? AND created_at >= ?")
        .run(nonce, Date.now() - 10 * 60 * 1000);
      return r.changes === 1;
    },
    getKv(k: string): string | undefined {
      return (db.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: string } | undefined)?.v;
    },
    setKv(k: string, v: string) {
      db.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
    },
  };
}
