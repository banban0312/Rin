import { and, eq, lte } from "drizzle-orm";
import type { CacheImpl, DB } from "../core/hono-types";
import { feeds } from "../db/schema";
import { clearFeedCollectionCaches } from "./clear-feed-cache";

/**
 * Publishes feeds whose scheduled time (publish_at) has arrived.
 *
 * Scheduled posts are stored with draft=1 and a future publish_at, so every
 * public read path (list/detail/timeline/search/RSS/sitemap/tag) stays gated by
 * the existing draft filter until this flips draft to 0.
 *
 * Runs from the per-minute cron in scheduled-handler. Lightweight by design:
 * a single UPDATE ... RETURNING plus cache invalidation only when something
 * was actually published.
 */
export async function publishDueFeeds(db: DB, cache: CacheImpl, nowSeconds: number = Math.floor(Date.now() / 1000)) {
    const published = await db.update(feeds)
        .set({ draft: 0 })
        .where(and(
            lte(feeds.publishAt, nowSeconds),
            eq(feeds.draft, 1),
        ))
        .returning({ id: feeds.id });

    if (published.length > 0) {
        await clearFeedCollectionCaches(cache);
    }

    return published;
}
