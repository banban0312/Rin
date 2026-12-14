import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { CacheImpl } from "../utils/cache";

// Heavy crontabs (friends/rss/sitemap) only need to run every 20 minutes, while
// scheduled publishing must react within a minute. The cron therefore fires
// every minute; the marker below throttles the heavy work.
const HEAVY_CRONTAB_INTERVAL_SECONDS = 20 * 60;
const CRONTAB_MARKER_KEY = "last_crontab_run_at";

export async function handleScheduled(
  _controller: ScheduledController | null,
  env: Env,
  ctx: ExecutionContext,
) {
  const schema = await import("../db/schema");
  const db = drizzle(env.DB, { schema });

  const serverConfig = new CacheImpl(db, env, "server.config", "database");
  const clientConfig = new CacheImpl(db, env, "client.config");
  const cache = new CacheImpl(db, env, "cache", undefined, clientConfig);

  // Lightweight: publish feeds whose scheduled time has arrived (every minute).
  const { publishDueFeeds } = await import("../services/publish-scheduled");
  await publishDueFeeds(db, cache);

  // Throttled: heavy crontabs at most once per HEAVY_CRONTAB_INTERVAL_SECONDS.
  const nowSeconds = Math.floor(Date.now() / 1000);
  const marker = await db.query.info.findFirst({
    where: eq(schema.info.key, CRONTAB_MARKER_KEY),
  });
  const lastRun = marker ? Number(marker.value) : 0;
  if (!Number.isFinite(lastRun) || nowSeconds - lastRun >= HEAVY_CRONTAB_INTERVAL_SECONDS) {
    // Write the marker before running so a crashing crontab cannot spin every minute.
    await db.insert(schema.info).values({ key: CRONTAB_MARKER_KEY, value: String(nowSeconds) })
      .onConflictDoUpdate({
        target: schema.info.key,
        set: { value: String(nowSeconds) },
      });

    const { friendCrontab } = await import("../services/friends");
    const { rssCrontab } = await import("../services/rss");
    const { sitemapCrontab } = await import("../services/sitemap");

    await friendCrontab(env, ctx, db, cache, serverConfig, clientConfig);
    await rssCrontab(env, db);
    await sitemapCrontab(env, db);
  }
}
