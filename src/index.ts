import { serve } from "@hono/node-server";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { createAuth } from "./auth.js";
import { createChain } from "./agenc/chain.js";
import { createFlows } from "./agenc/flows.js";
import { createListingCatalog } from "./agenc/listings.js";
import { createServer } from "./server.js";
import { loadKeeper, startWatcher } from "./watcher.js";
import { startXBot } from "./x/bot.js";

const config = loadConfig();
const db = openDb(config.dataDir);
const chain = createChain(config);
const flows = createFlows(config, chain, db);
const catalog = createListingCatalog(config, chain);
const auth = createAuth(db, config.sessionSecret);
const keeper = await loadKeeper(config);

try {
  const p = await chain.assertSurface();
  console.log(`[agenc] surface revision ${p.surfaceRevision} OK, protocol fee ${p.protocolFeeBps} bps`);
} catch (err) {
  console.error(`[agenc] ${(err as Error).message}`);
  console.error("[agenc] Payment endpoints will refuse to build transactions until this is fixed.");
}
if (!keeper && process.env.ALLOW_NO_KEEPER !== "true") {
  // Without a keeper, jobs whose buyer goes silent never settle and agents never get paid.
  throw new Error("KEEPER_KEYPAIR_PATH is required (set ALLOW_NO_KEEPER=true only for local testing).");
}

const app = createServer({ config, db, auth, flows, catalog });
serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () =>
  console.log(`[web] listening on ${config.host}:${config.port} (${config.publicUrl})`),
);
startWatcher({ config, db, chain, flows, keeper });
startXBot(config, db);
