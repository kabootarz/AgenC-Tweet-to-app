import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveReferrerBps, lamportsToSol, previewSplit } from "../src/agenc/fees.js";

test("referrer leg uses the configured value when there is room", () => {
  assert.equal(effectiveReferrerBps({ configuredBps: 500, protocolFeeBps: 500, operatorFeeBps: 0 }), 500);
});

test("referrer leg never exceeds 2000 bps", () => {
  assert.equal(effectiveReferrerBps({ configuredBps: 5000, protocolFeeBps: 500, operatorFeeBps: 0 }), 2000);
});

test("referrer leg shrinks to keep protocol + operator + referrer <= 4000 bps", () => {
  assert.equal(effectiveReferrerBps({ configuredBps: 2000, protocolFeeBps: 500, operatorFeeBps: 2000 }), 1500);
  assert.equal(effectiveReferrerBps({ configuredBps: 2000, protocolFeeBps: 500, operatorFeeBps: 3600 }), 0);
});

test("split is carved out of the price, worker keeps the remainder", () => {
  const s = previewSplit({ priceLamports: 1_000_000_000n, protocolFeeBps: 500, operatorFeeBps: 500, referrerFeeBps: 250 });
  assert.equal(s.protocol, 50_000_000n);
  assert.equal(s.operator, 50_000_000n);
  assert.equal(s.referrer, 25_000_000n);
  assert.equal(s.worker, 875_000_000n);
  assert.equal(s.protocol + s.operator + s.referrer + s.worker, 1_000_000_000n);
});

test("lamports format as SOL", () => {
  assert.equal(lamportsToSol(30_000_000n), "0.03");
  assert.equal(lamportsToSol(1_000_000_000n), "1");
});
