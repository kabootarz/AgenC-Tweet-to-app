import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isAddress } from "@solana/kit";

if (existsSync(".env") && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(".env");
}

function req(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required env var ${name} (see .env.example)`);
  return v;
}

function opt(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer`);
  return n;
}

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig() {
  const publicUrl = req("PUBLIC_URL").replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+$/.test(publicUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicUrl)) {
    throw new Error("PUBLIC_URL must be an https:// origin with no path (http is allowed only for localhost)");
  }
  const sessionSecret = req("SESSION_SECRET");
  if (sessionSecret.length < 32 || /change-me/i.test(sessionSecret)) {
    throw new Error("SESSION_SECRET must be a random string of at least 32 characters (e.g. `openssl rand -hex 32`)");
  }
  const referrerWallet = req("REFERRER_WALLET");
  if (!isAddress(referrerWallet)) throw new Error("REFERRER_WALLET is not a valid Solana address");
  const referrerFeeBps = int("REFERRER_FEE_BPS", 500);
  if (referrerFeeBps < 0 || referrerFeeBps > 2000) {
    throw new Error("REFERRER_FEE_BPS must be between 0 and 2000 (AgenC caps the referrer leg at 20%)");
  }
  const listingAllowlist = opt("LISTING_ALLOWLIST", "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const pda of listingAllowlist) {
    if (!isAddress(pda)) throw new Error(`LISTING_ALLOWLIST contains an invalid address: ${pda}`);
  }
  return {
    publicUrl,
    host: opt("HOST", "127.0.0.1"),
    port: int("PORT", 8787),
    dataDir: resolve(opt("DATA_DIR", "./data")),
    sessionSecret,
    rpcUrl: opt("SOLANA_RPC_URL", "https://api.mainnet-beta.solana.com"),
    indexerUrl: opt("AGENC_INDEXER_URL", "https://api.agenc.ag"),
    requiredSurfaceRevision: int("REQUIRED_SURFACE_REVISION", 8),
    referrerWallet,
    referrerFeeBps,
    listingAllowlist,
    trustProxy: opt("TRUST_PROXY", "false") === "true",
    maxJobsPerDay: int("MAX_JOBS_PER_DAY", 100),
    minProviderReputation: int("MIN_PROVIDER_REPUTATION", 0),
    keeperKeypairPath: opt("KEEPER_KEYPAIR_PATH", ""),
    x: {
      enabled: opt("X_ENABLED", "false") === "true",
      appKey: opt("X_APP_KEY", ""),
      appSecret: opt("X_APP_SECRET", ""),
      accessToken: opt("X_ACCESS_TOKEN", ""),
      accessSecret: opt("X_ACCESS_SECRET", ""),
      botUserId: opt("X_BOT_USER_ID", ""),
      pollSeconds: int("X_POLL_SECONDS", 60),
      dailyJobCap: int("X_DAILY_JOB_CAP", 20),
    },
  };
}
