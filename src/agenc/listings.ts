import { address } from "@solana/kit";
import { createIndexerClient, fetchAllMaybeAgentRegistration, fetchAllMaybeServiceListing } from "@tetsuo-ai/marketplace-sdk";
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

/** Listings the card offers: active, priced in SOL, above our reputation bar, optionally an allowlist. */
export function createListingCatalog(config: Config, chain: Chain) {
  const indexer = createIndexerClient({ baseUrl: config.indexerUrl });
  let cache: { at: number; items: CardListing[] } | null = null;

  let inflight: Promise<CardListing[]> | null = null;
  let failedAt = 0;
  const FAILURE_COOLDOWN_MS = 30_000;

  /** Two batched RPC reads for the whole page (listings, then their provider agents), not one per listing. */
  async function load(): Promise<CardListing[]> {
    const protocol = await chain.protocol();
    const page = await indexer.listings({ state: "Active", metadataValid: true, page: 1, pageSize: 100 });
    const allow = new Set(config.listingAllowlist);
    const items = page.items.filter((i) => (!allow.size || allow.has(i.pda)) && i.decoded.priceMint === null);
    if (!items.length) return [];
    const fetched = await fetchAllMaybeServiceListing(chain.rpc, items.map((i) => address(i.pda)));
    const live = items.flatMap((item, idx) => {
      const acc = fetched[idx];
      return acc?.exists && acc.data.priceMint.__option === "None" ? [{ item, data: acc.data }] : [];
    });
    if (!live.length) return [];
    const agents = await fetchAllMaybeAgentRegistration(chain.rpc, live.map((l) => l.data.providerAgent));
    const out: CardListing[] = [];
    live.forEach(({ item, data }, idx) => {
      const onChain = { data };
      const provider = agents[idx];
      const reputation = provider?.exists ? provider.data.reputation : 0;
      if (reputation < config.minProviderReputation) return;
      out.push({
        pda: item.pda,
        name: item.decoded.name,
        category: item.decoded.category,
        priceLamports: onChain.data.price.toString(),
        priceSol: lamportsToSol(onChain.data.price),
        providerReputation: reputation,
        ourFeeBps: effectiveReferrerBps({
          configuredBps: config.referrerFeeBps,
          protocolFeeBps: protocol.protocolFeeBps,
          operatorFeeBps: onChain.data.operatorFeeBps,
        }),
        totalHires: item.decoded.totalHires,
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
