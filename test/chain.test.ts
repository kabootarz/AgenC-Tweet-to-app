import { test } from "node:test";
import assert from "node:assert/strict";
import { address, AccountRole } from "@solana/kit";

process.env.PUBLIC_URL ??= "https://card.example.com";
process.env.SESSION_SECRET ??= "test-secret-0123456789abcdef0123456789";
process.env.REFERRER_WALLET ??= "11111111111111111111111111111112";
process.env.SOLANA_RPC_URL = "http://127.0.0.1:1"; // never reached: checks run before any RPC call

const { loadConfig } = await import("../src/config.js");
const { createChain } = await import("../src/agenc/chain.js");
const chain = createChain(loadConfig());
const BUYER = "Vote111111111111111111111111111111111111111";

test("refuses instructions for programs other than AgenC and compute budget", async () => {
  const ix = { programAddress: address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), accounts: [], data: new Uint8Array() };
  await assert.rejects(chain.buildForWallet(BUYER, [ix]), /unexpected program/);
});

test("refuses any signer other than the paying wallet", async () => {
  const { AGENC_COORDINATION_PROGRAM_ADDRESS } = await import("@tetsuo-ai/marketplace-sdk");
  const ix = {
    programAddress: AGENC_COORDINATION_PROGRAM_ADDRESS,
    accounts: [{ address: address("11111111111111111111111111111112"), role: AccountRole.WRITABLE_SIGNER }],
    data: new Uint8Array(),
  };
  await assert.rejects(chain.buildForWallet(BUYER, [ix]), /extra signer/);
});
