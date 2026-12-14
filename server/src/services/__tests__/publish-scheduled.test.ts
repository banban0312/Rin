import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { Database } from 'bun:sqlite';
import { FeedService } from '../feed';
import { publishDueFeeds } from '../publish-scheduled';
import { feeds } from '../../db/schema';
import { setupTestApp, createTestUser, cleanupTestDB } from '../../../tests/fixtures';
import type { TestCacheImpl } from '../../../tests/fixtures';

describe('publishDueFeeds', () => {
    let db: any;
    let sqlite: Database;
    let cache: TestCacheImpl;
    let clientConfig: TestCacheImpl;

    beforeEach(async () => {
        const ctx = await setupTestApp(FeedService);
        db = ctx.db;
        sqlite = ctx.sqlite;
        cache = ctx.cache;
        clientConfig = ctx.clientConfig;
        await createTestUser(sqlite);
    });

    afterEach(() => {
        cleanupTestDB(sqlite);
    });

    function insertFeed(options: { title: string; draft: number; publishAt: number | null; listed?: number }) {
        sqlite.prepare(
            'INSERT INTO feeds (title, content, uid, draft, listed, publish_at) VALUES (?, ?, 1, ?, ?, ?)'
        ).run(options.title, `content-of-${options.title}`, options.draft, options.listed ?? 1, options.publishAt);
        return sqlite.prepare('SELECT id FROM feeds WHERE title = ?').get(options.title) as { id: number };
    }

    async function getFeed(id: number) {
        return db.query.feeds.findFirst({ where: eq(feeds.id, id) });
    }

    it('publishes feeds whose scheduled time has arrived', async () => {
        const { id } = insertFeed({ title: 'due', draft: 1, publishAt: 1000 });

        const published = await publishDueFeeds(db, cache, 2000);

        expect(published).toEqual([{ id }]);
        const feed = await getFeed(id);
        expect(feed.draft).toBe(0);
    });

    it('publishes feeds exactly at the scheduled second', async () => {
        const { id } = insertFeed({ title: 'boundary', draft: 1, publishAt: 2000 });

        const published = await publishDueFeeds(db, cache, 2000);

        expect(published).toEqual([{ id }]);
        expect((await getFeed(id)).draft).toBe(0);
    });

    it('does not publish feeds scheduled in the future', async () => {
        const { id } = insertFeed({ title: 'future', draft: 1, publishAt: 3000 });

        const published = await publishDueFeeds(db, cache, 2000);

        expect(published).toEqual([]);
        expect((await getFeed(id)).draft).toBe(1);
    });

    it('ignores drafts without a schedule', async () => {
        const { id } = insertFeed({ title: 'plain-draft', draft: 1, publishAt: null });

        const published = await publishDueFeeds(db, cache, 2000);

        expect(published).toEqual([]);
        expect((await getFeed(id)).draft).toBe(1);
    });

    it('does not touch feeds that are already published', async () => {
        const { id } = insertFeed({ title: 'already-live', draft: 0, publishAt: 1000 });

        const published = await publishDueFeeds(db, cache, 2000);

        expect(published).toEqual([]);
        expect((await getFeed(id)).draft).toBe(0);
    });

    it('publishes multiple due feeds in one run', async () => {
        const a = insertFeed({ title: 'due-a', draft: 1, publishAt: 1000 });
        const b = insertFeed({ title: 'due-b', draft: 1, publishAt: 1500 });
        insertFeed({ title: 'not-due', draft: 1, publishAt: 5000 });

        const published = await publishDueFeeds(db, cache, 2000);

        expect(published).toEqual([{ id: a.id }, { id: b.id }]);
        expect((await getFeed(a.id)).draft).toBe(0);
        expect((await getFeed(b.id)).draft).toBe(0);
    });

    it('clears feed collection caches when something was published', async () => {
        await clientConfig.set('cache.enabled', true);
        await cache.set('feeds_page_1', { stale: true });
        await cache.set('search_foo', { stale: true });
        insertFeed({ title: 'due', draft: 1, publishAt: 1000 });

        await publishDueFeeds(db, cache, 2000);

        expect(await cache.get('feeds_page_1')).toBeNull();
        expect(await cache.get('search_foo')).toBeNull();
    });

    it('does not clear caches when nothing was published', async () => {
        await clientConfig.set('cache.enabled', true);
        await cache.set('feeds_page_1', { fresh: true });

        await publishDueFeeds(db, cache, 2000);

        expect(await cache.get('feeds_page_1')).toEqual({ fresh: true });
    });
});
