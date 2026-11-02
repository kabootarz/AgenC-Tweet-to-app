import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import QRCode from "qrcode";
import { settlementReceiptUrl } from "@tetsuo-ai/marketplace-sdk";
import { isAddress } from "@solana/kit";
import type { Config } from "./config.js";
import { PAY_TTL_MS, MAX_REJECTS, type Db, type Job } from "./db.js";
import type { Auth } from "./auth.js";
import { signInMessage } from "./auth.js";
import type { Flows } from "./agenc/flows.js";
import { UserFacingError } from "./agenc/flows.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ListingCatalog } from "./agenc/listings.js";
import { cardPage, homePage, mePage } from "./web/pages.js";
import { limitBody, rateLimit, securityHeaders } from "./security.js";

const SESSION_COOKIE = "t2a_session";
const PAY_ACTIONS = ["hire", "start", "cancel", "accept", "reject"] as const;
type PayAction = (typeof PAY_ACTIONS)[number];

export function createServer(deps: { config: Config; db: Db; auth: Auth; flows: Flows; catalog: ListingCatalog }) {
  const { config, db, auth, flows, catalog } = deps;
  const app = new Hono();
  const host = new URL(config.publicUrl).host;
  const tp = config.trustProxy;
  const MIN = 60_000;

  app.use("*", securityHeaders());
  app.use("/api/*", limitBody());
  app.use("/api/*", rateLimit({ name: "api", max: 300, windowMs: MIN, trustProxy: tp }));
  app.use("/api/pay/*", rateLimit({ name: "pay", max: 30, windowMs: MIN, trustProxy: tp }));
  app.use("/api/auth/*", rateLimit({ name: "auth", max: 20, windowMs: MIN, trustProxy: tp }));
  app.use("/api/qr/*", rateLimit({ name: "qr", max: 60, windowMs: MIN, trustProxy: tp }));
  app.post("/api/jobs/:id/draft", rateLimit({ name: "draft", max: 10, windowMs: MIN, trustProxy: tp }));
  app.post("/api/jobs/:id/fork", rateLimit({ name: "fork", max: 5, windowMs: MIN, trustProxy: tp }));
  app.post("/api/jobs/:id/fork", rateLimit({ name: "fork-day", max: 20, windowMs: 24 * 60 * MIN, trustProxy: tp }));
  // Our own POSTs must be same-origin JSON (blocks cross-site form posts / login CSRF).
  // Solana Pay POSTs come from wallet apps, carry no cookies, and are exempt.
  const origin = new URL(config.publicUrl).origin;
  app.use("/api/*", async (c, next) => {
    if (c.req.method === "POST" && !c.req.path.startsWith("/api/pay/")) {
      if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) {
        return c.json({ error: "Expected JSON" }, 415);
      }
      const o = c.req.header("origin");
      if (o && o !== origin) return c.json({ error: "Bad origin" }, 403);
    }
    await next();
  });
  // Assets a wallet app or X fetches from another origin.
  app.use("/static/*", async (c, next) => {
    await next();
    c.header("Cross-Origin-Resource-Policy", "cross-origin");
  });

  const sessionWallet = (c: Context) => auth.walletFromToken(getCookie(c, SESSION_COOKIE));
  // The person who filled in the card holds a draft token (returned once, kept in their browser).
  // Only they can see the job text before payment and get the Pay QR, so nobody can be made
  // to pay for a job request someone else wrote.
  // Random per draft, stored only as a hash. Sent as the X-Draft-Token header by the card, and as ?d= only
  // inside the Solana Pay URL (a wallet can't send headers).
  const isDrafter = (c: Context, job: Job) => {
    const token = c.req.header("x-draft-token") ?? c.req.query("d");
    if (!token || !job.draft_token_hash) return false;
    const a = Buffer.from(createHash("sha256").update(token).digest("hex"));
    const b = Buffer.from(job.draft_token_hash);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const fail = (c: Context, err: unknown, status: 400 | 500 = 400) => {
    const message = err instanceof UserFacingError ? err.message : "Something went wrong. Please try again.";
    if (!(err instanceof UserFacingError)) console.error(err);
    // `message` is what Solana Pay wallets display; `error` is what our own pages read.
    return c.json({ error: message, message }, err instanceof UserFacingError ? 400 : status);
  };

  // ---------- pages ----------
  app.get("/", (c) => c.html(homePage(config.publicUrl)));
  app.get("/me", (c) => c.html(mePage()));
  app.get("/j/:id", (c) => {
    const job = db.getJob(c.req.param("id"));
    if (!job) return c.text("Job not found", 404);
    return c.html(cardPage(config.publicUrl, job));
  });
  app.use("/static/*", serveStatic({ root: "./public" }));
  app.get("/og.png", serveStatic({ path: "./public/og.png" }));
  app.get("/api/health", (c) => c.json({ ok: true }));

  // ---------- listings + jobs ----------
  app.get("/api/listings", async (c) => {
    try {
      return c.json({ listings: await catalog.list() });
    } catch (err) {
      console.error(err);
      return c.json({ listings: [], error: "Could not load AgenC listings right now." }, 502);
    }
  });

  app.get("/api/jobs/:id", (c) => {
    const job = db.getJob(c.req.param("id"));
    if (!job) return c.json({ error: "Not found" }, 404);
    return c.json(publicJob(job, sessionWallet(c), isDrafter(c, job)));
  });

  app.post("/api/jobs/:id/draft", async (c) => {
    const job = db.getJob(c.req.param("id"));
    if (!job) return c.json({ error: "Not found" }, 404);
    if (job.status !== "draft") return c.json({ error: "This job already has a request." }, 400);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const title = String(body.title ?? "").trim();
    const brief = String(body.brief ?? "").trim();
    const listingPda = String(body.listing ?? "");
    if (body.adult !== true) return c.json({ error: "You must confirm you are 18 or older." }, 400);
    if (title.length < 3 || title.length > 120) return c.json({ error: "Title must be 3–120 characters." }, 400);
    if (brief.length > 1500) return c.json({ error: "Details must be under 1500 characters." }, 400);
    const listing = (await catalog.list()).find((l) => l.pda === listingPda);
    if (!listing) return c.json({ error: "Pick one of the listed agents." }, 400);
    const token = randomBytes(24).toString("base64url");
    const filled = db.fillDraft(job.id, {
      listing: listing.pda,
      listing_name: listing.name,
      price_lamports: listing.priceLamports,
      title,
      brief: brief || null,
      pay_expires_at: Date.now() + PAY_TTL_MS,
      draft_token_hash: createHash("sha256").update(token).digest("hex"),
    });
    if (!filled) return c.json({ error: "Someone else just filled in this card. Start a fresh card." }, 409);
    return c.json({ ...publicJob(db.getJob(job.id)!, sessionWallet(c), true), draftToken: token });
  });

  // Anyone holding a public card link can start a fresh card for the same request,
  // so nobody can lock a real user out of a card by squatting on it.
  app.post("/api/jobs/:id/fork", (c) => {
    const job = db.getJob(c.req.param("id"));
    if (!job) return c.json({ error: "Not found" }, 404);
    if (db.countForksSince(Date.now() - 24 * 60 * 60 * 1000) >= config.maxJobsPerDay) {
      return c.json({ error: "We've hit today's limit for fresh cards. Please try tomorrow." }, 429);
    }
    const fresh = db.createJob({ id: db.newJobId() });
    return c.json({ id: fresh.id });
  });

  app.get("/api/me/jobs", (c) => {
    const wallet = sessionWallet(c);
    if (!wallet) return c.json({ error: "Not signed in" }, 401);
    return c.json({ jobs: db.jobsForBuyer(wallet).map((j) => ({ id: j.id, title: j.title, status: j.status })) });
  });

  // ---------- Sign-In With Solana ----------
  app.get("/api/auth/nonce", (c) => {
    const wallet = c.req.query("wallet") ?? "";
    if (!isAddress(wallet)) return c.json({ error: "Bad wallet" }, 400);
    const nonce = auth.newNonce();
    const issuedAt = new Date().toISOString();
    return c.json({ nonce, issuedAt, message: signInMessage(host, wallet, nonce, issuedAt) });
  });

  app.post("/api/auth/verify", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const token = auth.signIn({
      host,
      wallet: String(body.wallet ?? ""),
      nonce: String(body.nonce ?? ""),
      issuedAt: String(body.issuedAt ?? ""),
      signature: String(body.signature ?? ""),
    });
    if (!token) return c.json({ error: "Sign-in failed" }, 401);
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 12 * 60 * 60 });
    return c.json({ ok: true });
  });

  app.post("/api/auth/logout", (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // ---------- Solana Pay transaction requests ----------
  app.use("/api/pay/*", async (c, next) => {
    c.header("Access-Control-Allow-Origin", "*");
    c.header("Cross-Origin-Resource-Policy", "cross-origin");
    c.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type");
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    await next();
  });

  app.get("/api/pay/:action/:id", (c) =>
    c.json({ label: "Tweet-to-App · AgenC", icon: `${config.publicUrl}/static/icon.png` }),
  );

  app.post("/api/pay/:action/:id", async (c) => {
    const action = c.req.param("action") as PayAction;
    if (!PAY_ACTIONS.includes(action)) return c.json({ error: "Unknown action" }, 404);
    const job = db.getJob(c.req.param("id"));
    if (!job) return c.json({ error: "Job not found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { account?: string };
    const wallet = String(body.account ?? "");
    if (!isAddress(wallet)) return c.json({ error: "Bad account" }, 400);
    if (action === "hire" && !isDrafter(c, job)) {
      return c.json({ error: "Only the person who filled in this card can pay for it. Start a fresh card." }, 403);
    }
    try {
      const result =
        action === "hire"
          ? await flows.buildHire(job, wallet)
          : action === "start"
            ? await flows.buildStart(job, wallet)
            : action === "cancel"
              ? await flows.buildCancel(job, wallet)
            : action === "accept"
              ? await flows.buildAccept(job, wallet)
              : await flows.buildReject(job, wallet, c.req.query("reason") ?? "");
      return c.json(result);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.get("/api/qr/:action/:id", async (c) => {
    const action = c.req.param("action") as PayAction;
    const id = c.req.param("id");
    const qrJob = db.getJob(id);
    if (!PAY_ACTIONS.includes(action) || !qrJob) return c.text("Not found", 404);
    if (action === "hire" && !isDrafter(c, qrJob)) return c.text("Forbidden", 403);
    const params = new URLSearchParams();
    if (action === "hire") params.set("d", c.req.query("d")!);
    const reason = c.req.query("reason");
    if (reason) params.set("reason", reason.slice(0, 500));
    const qs = params.toString();
    const target = `${config.publicUrl}/api/pay/${action}/${id}${qs ? `?${qs}` : ""}`;
    const svg = await QRCode.toString(`solana:${encodeURIComponent(target)}`, { type: "svg", margin: 1 });
    return c.body(svg, 200, { "content-type": "image/svg+xml", "cache-control": "no-store" });
  });

  // ---------- hosted job specs (pinned on-chain; must stay served) ----------
  app.get("/api/job-specs/:hash", async (c) => {
    const hash = c.req.param("hash");
    if (!/^[0-9a-f]{64}$/.test(hash)) return c.text("Not found", 404);
    try {
      const json = await readFile(join(flows.specDir, `${hash}.json`), "utf8");
      return c.body(json, 200, { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=31536000, immutable" });
    } catch {
      return c.text("Not found", 404);
    }
  });

  return app;
}

/** What anyone can see about a job, plus private fields for the wallet that paid. */
function publicJob(job: Job, viewer: string | null, drafter = false) {
  const isBuyer = !!viewer && viewer === job.buyer;
  const canSeeText = isBuyer || (drafter && !job.buyer);
  const price = job.price_lamports ? BigInt(job.price_lamports) : null;
  return {
    id: job.id,
    status: job.status,
    // Job text is only shown to the payer, so a stranger can't post text under someone's tweet via the card.
    title: canSeeText ? job.title : null,
    brief: canSeeText ? job.brief : null,
    isDrafter: drafter,
    listingName: job.listing_name,
    priceSol: price === null ? null : (Number(price) / 1e9).toString(),
    isBuyer,
    deliverable: isBuyer ? job.deliverable : null,
    reviewDeadline: isBuyer ? job.review_deadline : null,
    rejectCount: job.reject_count,
    maxRejects: MAX_REJECTS,
    receiptUrl: job.settle_sig ? settlementReceiptUrl(job.settle_sig) : null,
    // Raw errors can contain RPC URLs or internals; never show them publicly.
    error: job.status === "failed" ? "This job could not continue. Please tag the bot for a new card." : null,
  };
}
