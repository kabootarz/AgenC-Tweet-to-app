import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";

function withEnv(env: Record<string, string>, fn: () => void) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try { fn(); } finally { process.env = saved; }
}
const base = { PUBLIC_URL: "https://card.example.com", SESSION_SECRET: "x".repeat(40), REFERRER_WALLET: "11111111111111111111111111111112" };

test("rejects weak or placeholder session secrets", () => {
  withEnv({ ...base, SESSION_SECRET: "short" }, () => assert.throws(loadConfig, /SESSION_SECRET/));
  withEnv({ ...base, SESSION_SECRET: "change-me-to-a-long-random-string-please" }, () => assert.throws(loadConfig, /SESSION_SECRET/));
});
test("rejects an invalid referrer wallet and out-of-range fee", () => {
  withEnv({ ...base, REFERRER_WALLET: "not-a-wallet" }, () => assert.throws(loadConfig, /REFERRER_WALLET/));
  withEnv({ ...base, REFERRER_FEE_BPS: "2500" }, () => assert.throws(loadConfig, /REFERRER_FEE_BPS/));
});
test("requires https for the public URL", () => {
  withEnv({ ...base, PUBLIC_URL: "http://card.example.com" }, () => assert.throws(loadConfig, /PUBLIC_URL/));
  withEnv(base, () => assert.equal(loadConfig().publicUrl, "https://card.example.com"));
});
