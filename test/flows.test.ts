import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PUBLIC_URL ??= "https://card.example.com";
process.env.SESSION_SECRET ??= "test-secret-0123456789abcdef0123456789";
process.env.REFERRER_WALLET ??= "11111111111111111111111111111112";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "t2a-"));

const { loadConfig } = await import("../src/config.js");
const { openDb } = await import("../src/db.js");
const { createFlows, UserFacingError } = await import("../src/agenc/flows.js");

const config = loadConfig();
const db = openDb(config.dataDir);
const touched: string[] = [];
const chain = new Proxy({}, { get: (_t, k) => () => { touched.push(String(k)); throw new Error("chain must not be reached"); } }) as never;
const flows = createFlows(config, chain, db);
const A = "Vote111111111111111111111111111111111111111";
const B = "Stake11111111111111111111111111111111111111";

function payableJob() {
  const job = db.createJob({ id: db.newJobId() });
  return db.updateJob(job.id, { status: "awaiting_payment", listing: A, title: "Tip calculator", price_lamports: "1000", pay_expires_at: Date.now() + 60_000 });
}

test("a second wallet cannot take over a job another wallet is paying", async () => {
  const job = payableJob();
  assert.equal(db.claimPayLock(job.id, A, 180_000), true);
  await assert.rejects(flows.buildHire(db.getJob(job.id)!, B), (e) => e instanceof UserFacingError && /paying for this card/.test(e.message));
  assert.deepEqual(touched, []);
});

test("pay lock: same wallet can renew; another wallet only after it lapses", () => {
  const job = payableJob();
  assert.equal(db.claimPayLock(job.id, A, 180_000), true);
  assert.equal(db.claimPayLock(job.id, A, 180_000), true);
  assert.equal(db.claimPayLock(job.id, B, 180_000), false);
  db.raw.prepare("UPDATE jobs SET pay_lock_at = ? WHERE id = ?").run(Date.now() - 200_000, job.id);
  assert.equal(db.claimPayLock(job.id, B, 180_000), true);
  db.updateJob(job.id, { status: "paid" });
  assert.equal(db.claimPayLock(job.id, B, 180_000), false, "never once paid");
});

test("every built hire is kept as a candidate (so a late landing is still adopted)", () => {
  const job = payableJob();
  const c = { job_id: job.id, buyer: A, task_id_hex: "00", spec_json: "{}", spec_hash_hex: "11", referrer_fee_bps: 500, price_lamports: "1000" };
  db.addCandidate({ ...c, task_pda: "TaskA" });
  db.addCandidate({ ...c, task_pda: "TaskB", buyer: B });
  db.addCandidate({ ...c, task_pda: "TaskA" });
  assert.deepEqual(db.candidatesFor(job.id).map((x) => x.task_pda).sort(), ["TaskA", "TaskB"]);
});

test("the referrer wallet cannot hire through its own card", async () => {
  await assert.rejects(flows.buildHire(payableJob(), config.referrerWallet), UserFacingError);
});

test("expired payment links are refused without touching the job (a late tx may still land)", async () => {
  const job = db.updateJob(payableJob().id, { pay_expires_at: Date.now() - 1 });
  await assert.rejects(flows.buildHire(job, A), /expired/);
  assert.equal(db.getJob(job.id)!.status, "awaiting_payment");
});

test("only the payer can cancel, and only before work starts", async () => {
  const job = db.updateJob(payableJob().id, { buyer: A, status: "blocked", task_pda: "TaskX" });
  await assert.rejects(flows.buildCancel(job, B), /Only the wallet that paid/);
  const active = db.updateJob(job.id, { status: "active" });
  await assert.rejects(flows.buildCancel(active, A), /can no longer be cancelled/);
});

test("approve is refused after the review deadline (the keeper settles)", async () => {
  const job = db.updateJob(payableJob().id, { buyer: A, status: "in_review", review_deadline: Date.now() - 1000 });
  await assert.rejects(flows.buildAccept(job, A), /approved automatically/);
});

test("only the paying wallet can start, approve or reject", async () => {
  const job = db.updateJob(payableJob().id, { buyer: A, status: "in_review" });
  await assert.rejects(flows.buildAccept(job, B), /Only the wallet that paid/);
  await assert.rejects(flows.buildReject(job, B, "no"), /Only the wallet that paid/);
  await assert.rejects(flows.buildStart(job, B), /Only the wallet that paid/);
  assert.deepEqual(touched, []);
});

test("reject needs a reason and respects the reject limit", async () => {
  const job = db.updateJob(payableJob().id, { buyer: A, status: "in_review" });
  await assert.rejects(flows.buildReject(job, A, "   "), /reason/);
  const maxed = db.updateJob(job.id, { reject_count: 2 });
  await assert.rejects(flows.buildReject(maxed, A, "bad"), /reject limit/);
});

test("nobody can pay again once any earlier hire for the card has landed", async () => {
  const job = payableJob();
  db.addCandidate({ task_pda: "LandedTask", job_id: job.id, buyer: A, task_id_hex: "00", spec_json: "{}", spec_hash_hex: "11", referrer_fee_bps: 500, price_lamports: "1000" });
  const fakeChain = { task: async (pda: string) => (pda === "LandedTask" ? {} : null) } as never;
  const f = createFlows(config, fakeChain, db);
  await assert.rejects(f.buildHire(db.getJob(job.id)!, B), /already paid/);
});

test("only one of two racing drafts wins", () => {
  const job = db.createJob({ id: db.newJobId() });
  const f = { listing: A, listing_name: "x", price_lamports: "1", title: "t", brief: null, pay_expires_at: Date.now() + 1000, draft_token_hash: "h" };
  assert.equal(db.fillDraft(job.id, f), true);
  assert.equal(db.fillDraft(job.id, { ...f, title: "attacker" }), false);
  assert.equal(db.getJob(job.id)!.title, "t");
});

test("idle fresh cards expire and stop counting against the daily budget", () => {
  const job = db.createJob({ id: db.newJobId() });
  db.raw.prepare("UPDATE jobs SET created_at = ? WHERE id = ?").run(Date.now() - 31 * 60_000, job.id);
  const before = db.countForksSince(0);
  db.expireStaleForks(30 * 60_000);
  assert.equal(db.getJob(job.id)!.status, "expired");
  assert.equal(db.countForksSince(0), before - 1);
});
