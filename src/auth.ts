import { createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { getAddressEncoder, getBase58Encoder, address } from "@solana/kit";
import type { Db } from "./db.js";

/**
 * Sign-In With Solana: the buyer signs a plain text message (no transaction,
 * no fee). We use it only to show a job's private preview and review buttons
 * to the wallet that paid. On-chain, AgenC enforces the same rule for
 * approve / reject regardless of what this server does.
 */

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function signInMessage(host: string, wallet: string, nonce: string, issuedAt: string) {
  return [
    `${host} wants you to sign in with your Solana account:`,
    wallet,
    "",
    "View and review your Tweet-to-App jobs. This is not a transaction and costs nothing.",
    "",
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
  ].join("\n");
}

export function verifyWalletSignature(wallet: string, message: string, signatureBase58: string): boolean {
  try {
    const pub = Buffer.from(getAddressEncoder().encode(address(wallet)));
    const sig = Buffer.from(getBase58Encoder().encode(signatureBase58));
    if (sig.length !== 64) return false;
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, pub]), format: "der", type: "spki" });
    return verify(null, Buffer.from(message, "utf8"), key, sig);
  } catch {
    return false;
  }
}

export function createAuth(db: Db, secret: string) {
  const mac = (payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");

  return {
    newNonce(): string {
      const nonce = randomBytes(16).toString("hex");
      db.addNonce(nonce);
      return nonce;
    },
    /** Verify a signed sign-in message and return a session token, or null. */
    signIn(input: { host: string; wallet: string; nonce: string; issuedAt: string; signature: string }): string | null {
      const issued = Date.parse(input.issuedAt);
      if (!Number.isFinite(issued) || Math.abs(Date.now() - issued) > 10 * 60 * 1000) return null;
      const message = signInMessage(input.host, input.wallet, input.nonce, input.issuedAt);
      if (!verifyWalletSignature(input.wallet, message, input.signature)) return null;
      if (!db.consumeNonce(input.nonce)) return null;
      const payload = `${input.wallet}.${Date.now() + SESSION_TTL_MS}`;
      return `${payload}.${mac(payload)}`;
    },
    /** The wallet a session token belongs to, or null if missing, forged or expired. */
    walletFromToken(token: string | undefined): string | null {
      if (!token) return null;
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const [wallet, expiry, sig] = parts as [string, string, string];
      const expected = Buffer.from(mac(`${wallet}.${expiry}`));
      const given = Buffer.from(sig);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      if (Date.now() > Number(expiry)) return null;
      return wallet;
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;
