import { test } from "node:test";
import assert from "node:assert/strict";
import { createListingCatalog, fixedText } from "../src/agenc/listings.js";

test("fixedText trims zero padding and control characters", () => {
  const bytes = new Uint8Array(32);
  bytes.set(new TextEncoder().encode("Rapid Bugfix\u0007"));
  assert.equal(fixedText(bytes), "Rapid Bugfix");
  assert.equal(fixedText(new Uint8Array(32)), "");
});

test("catalog pages through the indexer and ignores malformed items", async () => {
  const A = "Vote111111111111111111111111111111111111111";
  const B = "Stake11111111111111111111111111111111111111";
  const seenPages: string[] = [];
  const fakeFetch = (async (url: URL) => {
    const page = url.searchParams.get("page")!;
    seenPages.push(page);
    const items = page === "1" ? [{ pda: A }, { pda: "not-an-address" }, { nope: true }] : page === "2" ? [{ pda: B }] : [];
    return new Response(JSON.stringify({ total: 2, items }), { status: 200 });
  }) as unknown as typeof fetch;
  const asked: string[][] = [];
  const chain = {
    protocol: async () => ({ protocolFeeBps: 500 }),
    rpc: {
      getMultipleAccounts: (addrs: string[]) => ({
        send: async () => {
          asked.push(addrs.map(String));
          return { context: { slot: 1n }, value: addrs.map(() => null) };
        },
      }),
    },
  };
  const config = { indexerUrl: "https://api.agenc.ag", listingAllowlist: [], minProviderReputation: 0, referrerFeeBps: 500 };
  const catalog = createListingCatalog(config as never, chain as never, fakeFetch);
  assert.deepEqual(await catalog.list(), []);
  assert.deepEqual(seenPages, ["1", "2"]);
  assert.deepEqual(asked, [[A, B]]);
});

test("catalog surfaces indexer outages as errors", async () => {
  const fakeFetch = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
  const chain = { protocol: async () => ({ protocolFeeBps: 500 }), rpc: {} };
  const config = { indexerUrl: "https://api.agenc.ag", listingAllowlist: [], minProviderReputation: 0, referrerFeeBps: 500 };
  const catalog = createListingCatalog(config as never, chain as never, fakeFetch);
  await assert.rejects(catalog.list(), /indexer HTTP 503/);
});
