import { address, isAddress } from "@solana/kit";
import { fetchAllMaybeAgentRegistration, fetchAllMaybeServiceListing } from "@tetsuo-ai/marketplace-sdk";
import type { Config } from "../config.js";
import type { Chain } from "./chain.js";
import { effectiveReferrerBps, lamportsToSol } from "./fees.js";

export interface CardListing {
  pda: string;
  name: string;
  category: string;
  priceLamports: string;
  priceSol: string;
  providerReputation: number;
  ourFeeBps: number;
  totalHires: string;
}

const CACHE_MS = 5 * 60 * 1000;
const MAX_LISTINGS = 20;
const MAX_INDEXER_PAGES = 5;
const LISTING_ACTIVE = 0; // ListingState.Active

/** On-chain names are fixed 32-byte UTF-8 fields padded with zeros. */
export function fixedText(bytes: ArrayLike<number>): string {
  const arr = Uint8Array.from(bytes);
  const end = arr.indexOf(0);
  return new TextDecoder("utf-8", { fatal: false })
    .decode(end === -1 ? arr : arr.subarray(0, end))
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 64);
}

/** Listings the card offers: active, priced in SOL, above our reputation bar, optionally an allowlist. */
export function createListingCatalog(config: Config, chain: Chain, fetchImpl: typeof fetch = fetch) {
  let cache: { at: number; items: CardListing[] } | null = null;

  let inflight: Promise<CardListing[]> | null = null;
  let failedAt = 0;
  const FAILURE_COOLDOWN_MS = 30_000;

  /**
   * The indexer is used only to discover listing addresses. Everything shown or charged (name, price,
   * state, fees) is read from the chain. (SDK 0.13's strict indexer client rejects every listing because
   * on-chain listing accounts are allocated at full size and carry trailing padding.)
   */
  async function discover(): Promise<string[]> {
    const pdas: string[] = [];
    for (let page = 1; page <= MAX_INDEXER_PAGES; page++) {
      const url = new URL("/api/explorer/listings", config.indexerUrl);
      url.search = new URLSearchParams({ state: "Active", metadataValid: "true", page: String(page), pageSize: "100" }).toString();
      const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`indexer HTTP ${res.status}`);
      const body = (await res.json()) as { items?: unknown; total?: unknown };
      const items = Array.isArray(body.items) ? body.items : [];
      for (const it of items) {
        const pda = (it as { pda?: unknown })?.pda;
        if (typeof pda === "string" && isAddress(pda) && !pdas.includes(pda)) pdas.push(pda);
      }
      const total = typeof body.total === "number" ? body.total : 0;
      if (!items.length || pdas.length >= total) break;
    }
    return pdas;
  }

  /** Two batched RPC reads for the whole page (listings, then their provider agents), not one per listing. */
  async function load(): Promise<CardListing[]> {
    const protocol = await chain.protocol();
    const allow = new Set(config.listingAllowlist);
    const pdas = (await discover()).filter((p) => !allow.size || allow.has(p));
    if (!pdas.length) return [];
    const fetched: Awaited<ReturnType<typeof fetchAllMaybeServiceListing>> = [];
    for (let i = 0; i < pdas.length; i += 100) {
      fetched.push(...(await fetchAllMaybeServiceListing(chain.rpc, pdas.slice(i, i + 100).map((p) => address(p)))));
    }
    const live = pdas.flatMap((pda, idx) => {
      const acc = fetched[idx];
      return acc?.exists && acc.data.priceMint.__option === "None" && acc.data.state === LISTING_ACTIVE
        ? [{ pda, data: acc.data }]
        : [];
    });
    if (!live.length) return [];
    const agents = await fetchAllMaybeAgentRegistration(chain.rpc, live.map((l) => l.data.providerAgent));
    const out: CardListing[] = [];
    live.forEach(({ pda, data }, idx) => {
      const provider = agents[idx];
      const reputation = provider?.exists ? provider.data.reputation : 0;
      if (reputation < config.minProviderReputation) return;
      const name = fixedText(data.name);
      if (!name) return;
      out.push({
        pda,
        name,
        category: fixedText(data.category),
        priceLamports: data.price.toString(),
        priceSol: lamportsToSol(data.price),
        providerReputation: reputation,
        ourFeeBps: effectiveReferrerBps({
          configuredBps: config.referrerFeeBps,
          protocolFeeBps: protocol.protocolFeeBps,
          operatorFeeBps: data.operatorFeeBps,
        }),
        totalHires: data.totalHires.toString(),
      });
    });
    return out.sort((a, b) => b.providerReputation - a.providerReputation).slice(0, MAX_LISTINGS);
  }

  return {
    /** Cached for 5 min; concurrent callers share one load; failures are cached for 30 s. */
    async list(): Promise<CardListing[]> {
      if (cache && Date.now() - cache.at < CACHE_MS) return cache.items;
      if (Date.now() - failedAt < FAILURE_COOLDOWN_MS) throw new Error("Listings temporarily unavailable");
      inflight ??= load()
        .then((items) => {
          cache = { at: Date.now(), items };
          return items;
        })
        .catch((err) => {
          failedAt = Date.now();
          throw err;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
  };
}

export type ListingCatalog = ReturnType<typeof createListingCatalog>;
