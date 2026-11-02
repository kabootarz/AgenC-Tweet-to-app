import { TwitterApi } from "twitter-api-v2";
import type { Config } from "../config.js";
import type { Db } from "../db.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SINCE_KEY = "x_since_id";

/**
 * Polls the bot's mentions and replies ONCE per new request with a job card
 * link. X rules: we only reply when tagged, never post unsolicited, and the
 * account should carry X's "Automated" label linked to the owner account.
 *
 * Cost (X API pay-per-use): reading own mentions is an owned read; each reply
 * with a link is billed as a post with a URL. Caps below bound the spend.
 */
export function startXBot(config: Config, db: Db) {
  if (!config.x.enabled) {
    console.log("[x] bot disabled (X_ENABLED=false)");
    return () => {};
  }
  const client = new TwitterApi({
    appKey: config.x.appKey,
    appSecret: config.x.appSecret,
    accessToken: config.x.accessToken,
    accessSecret: config.x.accessSecret,
  });

  async function poll() {
    const since = db.getKv(SINCE_KEY);
    const timeline = await client.v2.userMentionTimeline(config.x.botUserId, {
      max_results: 20,
      ...(since ? { since_id: since } : {}),
      expansions: ["author_id"],
      "user.fields": ["username"],
    });
    const tweets = [...(timeline.data.data ?? [])].reverse(); // oldest first
    const users = new Map((timeline.includes?.users ?? []).map((u) => [u.id, u.username]));

    for (const tweet of tweets) {
      db.setKv(SINCE_KEY, tweet.id);
      if (tweet.author_id === config.x.botUserId) continue;
      if (db.getJobByTweet(tweet.id)) continue;
      const author = tweet.author_id ?? "";
      if (db.countBotJobsSince(Date.now() - DAY_MS) >= config.x.dailyJobCap) {
        console.log(`[x] daily cap reached, skipping ${tweet.id}`);
        continue;
      }
      if (author && db.countAuthorJobsSince(author, Date.now() - DAY_MS) >= 1) {
        console.log(`[x] author ${author} already has a job today, skipping ${tweet.id}`);
        continue;
      }
      const job = db.createJob({
        id: db.newJobId(),
        status: "draft",
        x_tweet_id: tweet.id,
        x_author_id: author || null,
        x_author_handle: users.get(author) ?? null,
      });
      const url = `${config.publicUrl}/j/${job.id}`;
      try {
        await client.v2.reply(`Here's your job card. Pick an AgenC agent, describe the job, and pay with one scan: ${url}`, tweet.id);
        console.log(`[x] replied to ${tweet.id} with job ${job.id}`);
      } catch (err) {
        db.updateJob(job.id, { status: "failed", error: `X reply failed: ${(err as Error).message}` });
      }
    }
  }

  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await poll();
    } catch (err) {
      console.error("[x] poll failed", (err as Error).message);
    } finally {
      busy = false;
    }
  }, config.x.pollSeconds * 1000);
  return () => clearInterval(timer);
}
