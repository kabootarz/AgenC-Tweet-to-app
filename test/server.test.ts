import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PUBLIC_URL = "https://card.example.com";
process.env.SESSION_SECRET = "test-secret-0123456789abcdef0123456789";
process.env.REFERRER_WALLET = "11111111111111111111111111111112";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "t2a-"));

const { loadConfig } = await import("../src/config.js");
const { openDb } = await import("../src/db.js");
const { createAuth } = await import("../src/auth.js");
const { createServer } = await import("../src/server.js");
const { UserFacingError } = await import("../src/agenc/flows.js");

const config = loadConfig();
const db = openDb(config.dataDir);
const auth = createAuth(db, config.sessionSecret);
const LISTING = "So11111111111111111111111111111111111111112";
const catalog = {
  list: async () => [
    { pda: LISTING, name: "Landing page builder", category: "web", priceLamports: "30000000", priceSol: "0.03", providerReputation: 5000, ourFeeBps: 500, totalHires: "3" },
  ],
};
const flows = {
  specDir: join(config.dataDir, "job-specs"),
  buildHire: async () => {
    throw new UserFacingError("stubbed");
  },
} as never;
const app = createServer({ config, db, auth, flows, catalog });
const { createHash } = await import("node:crypto");
/** Give a job a known drafter token (as if this browser had filled it in). */
function giveToken(jobId: string): string {
  const token = `tok-${jobId}`;
  db.updateJob(jobId, { draft_token_hash: createHash("sha256").update(token).digest("hex") });
  return token;
}

test("card page carries the X player card tags", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const res = await app.request(`/j/${job.id}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /twitter:card" content="player"/);
  assert.match(html, new RegExp(`twitter:player" content="https://card.example.com/j/${job.id}"`));
});

test("draft requires 18+, a title, and a listed agent", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const post = (body: object) =>
    app.request(`/api/jobs/${job.id}/draft`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post({ listing: LISTING, title: "Tip calc" })).status, 400);
  assert.equal((await post({ listing: "nope", title: "Tip calc", adult: true })).status, 400);
  const ok = await post({ listing: LISTING, title: "Tip calculator", brief: "Splits bills", adult: true });
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { status: string; priceSol: string; draftToken: string };
  assert.equal(body.status, "awaiting_payment");
  assert.equal(body.priceSol, "0.03");
  assert.ok(body.draftToken.length >= 32, "random token returned once");
  assert.notEqual(db.getJob(job.id)!.draft_token_hash, body.draftToken, "only a hash is stored");
  const second = await post({ listing: LISTING, title: "Something else", adult: true });
  assert.equal(second.status, 400, "a filled card can't be filled again");
});

test("deliverable is hidden from everyone but the paying wallet", async () => {
  const job = db.createJob({ id: db.newJobId() });
  db.updateJob(job.id, { status: "in_review", buyer: "Vote111111111111111111111111111111111111111", deliverable: "https://secret.example/app" });
  const res = await app.request(`/api/jobs/${job.id}`);
  const body = (await res.json()) as { deliverable: string | null; isBuyer: boolean };
  assert.equal(body.isBuyer, false);
  assert.equal(body.deliverable, null);
});

test("Solana Pay GET answers label/icon; POST returns user-facing errors", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const get = await app.request(`/api/pay/hire/${job.id}`);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("access-control-allow-origin"), "*");
  const post = await app.request(`/api/pay/hire/${job.id}?d=${giveToken(job.id)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ account: "Vote111111111111111111111111111111111111111" }),
  });
  assert.equal(post.status, 400);
  // `message` is what Solana Pay wallets (Phantom, Solflare) show the user.
  assert.deepEqual(await post.json(), { error: "stubbed", message: "stubbed" });
});

test("QR endpoint returns an SVG", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const res = await app.request(`/api/qr/hire/${job.id}?d=${giveToken(job.id)}`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<svg/);
});

test("security headers: only X may frame the card; no X-Frame-Options; strict CSP", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const res = await app.request(`/j/${job.id}`);
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /frame-ancestors 'self' https:\/\/twitter\.com https:\/\/\*\.twitter\.com https:\/\/x\.com https:\/\/\*\.x\.com/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.equal(res.headers.get("x-frame-options"), null);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.doesNotMatch(await res.text(), /<script>(?!<\/)/, "no inline scripts");
});

test("failed jobs never expose raw internal errors", async () => {
  const job = db.createJob({ id: db.newJobId() });
  db.updateJob(job.id, { status: "failed", error: "fetch failed https://rpc.example/?api-key=SECRET" });
  const body = (await (await app.request(`/api/jobs/${job.id}`)).json()) as { error: string };
  assert.doesNotMatch(body.error, /SECRET|rpc/);
});

test("oversized bodies are refused", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const res = await app.request(`/api/jobs/${job.id}/draft`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(64 * 1024) },
    body: JSON.stringify({ title: "x".repeat(64 * 1024) }),
  });
  assert.equal(res.status, 413);
});

test("draft submissions are rate limited per client", async () => {
  const job = db.createJob({ id: db.newJobId() });
  let last = 0;
  for (let i = 0; i < 12; i++) {
    const res = await app.request(`/api/jobs/${job.id}/draft`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9" },
      body: "{}",
    });
    last = res.status;
  }
  assert.equal(last, 429);
});

test("job text is hidden from anyone but the payer", async () => {
  const job = db.createJob({ id: db.newJobId() });
  db.updateJob(job.id, { status: "awaiting_payment", title: "rude text" });
  const body = (await (await app.request(`/api/jobs/${job.id}`)).json()) as { title: string | null };
  assert.equal(body.title, null);
});

test("our POSTs must be same-origin JSON (no form-post CSRF)", async () => {
  const form = await app.request("/api/auth/verify", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
  assert.equal(form.status, 415);
  const cross = await app.request("/api/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: "{}",
  });
  assert.equal(cross.status, 403);
});

test("anyone can start a fresh card, so a squatted card can't lock a user out", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const res = await app.request(`/api/jobs/${job.id}/fork`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(res.status, 200);
  const { id } = (await res.json()) as { id: string };
  assert.notEqual(id, job.id);
  assert.equal(db.getJob(id)!.status, "draft");
});

test("cancel is a supported Solana Pay action", async () => {
  const job = db.createJob({ id: db.newJobId() });
  const res = await app.request(`/api/qr/cancel/${job.id}`);
  assert.equal(res.status, 200);
});

test("only the person who filled in the card can pay for it or read its text", async () => {
  const job = db.createJob({ id: db.newJobId() });
  db.updateJob(job.id, { status: "awaiting_payment", title: "Tip calculator", brief: "split bills" });
  const token = giveToken(job.id);
  const pay = (q: string) =>
    app.request(`/api/pay/hire/${job.id}${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: "Vote111111111111111111111111111111111111111" }) });
  assert.equal((await pay("")).status, 403);
  assert.equal((await pay("?d=wrong")).status, 403);
  assert.equal((await app.request(`/api/qr/hire/${job.id}`)).status, 403);
  const anon = (await (await app.request(`/api/jobs/${job.id}`)).json()) as { title: string | null; isDrafter: boolean };
  assert.equal(anon.title, null);
  assert.equal(anon.isDrafter, false);
  const mine = (await (await app.request(`/api/jobs/${job.id}`, { headers: { "x-draft-token": token } })).json()) as { title: string; brief: string; isDrafter: boolean };
  assert.equal(mine.title, "Tip calculator");
  assert.equal(mine.brief, "split bills");
  assert.equal(mine.isDrafter, true);
});

test("fresh cards don't use up the X bot's daily replies", async () => {
  const before = db.countBotJobsSince(0);
  const job = db.createJob({ id: db.newJobId() });
  await app.request(`/api/jobs/${job.id}/fork`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(db.countBotJobsSince(0), before);
});
