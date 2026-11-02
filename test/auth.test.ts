import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddressDecoder, getBase58Decoder } from "@solana/kit";
import { createAuth, signInMessage, verifyWalletSignature } from "../src/auth.js";
import { openDb } from "../src/db.js";

function wallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const address = getAddressDecoder().decode(raw);
  const signB58 = (msg: string) => getBase58Decoder().decode(sign(null, Buffer.from(msg), privateKey));
  return { address: String(address), signB58 };
}

test("a real wallet signature verifies; a tampered message does not", () => {
  const w = wallet();
  const msg = signInMessage("card.example.com", w.address, "abc", new Date().toISOString());
  const sig = w.signB58(msg);
  assert.equal(verifyWalletSignature(w.address, msg, sig), true);
  assert.equal(verifyWalletSignature(w.address, msg + "x", sig), false);
  assert.equal(verifyWalletSignature(wallet().address, msg, sig), false);
});

test("sign-in issues a session for the signer only, and nonces are single use", () => {
  const db = openDb(mkdtempSync(join(tmpdir(), "t2a-")));
  const auth = createAuth(db, "test-secret");
  const w = wallet();
  const nonce = auth.newNonce();
  const issuedAt = new Date().toISOString();
  const signature = w.signB58(signInMessage("h", w.address, nonce, issuedAt));
  const token = auth.signIn({ host: "h", wallet: w.address, nonce, issuedAt, signature });
  assert.ok(token);
  assert.equal(auth.walletFromToken(token!), w.address);
  assert.equal(auth.signIn({ host: "h", wallet: w.address, nonce, issuedAt, signature }), null, "nonce reuse");
  const forged = token!.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
  assert.equal(auth.walletFromToken(forged), null);
});
