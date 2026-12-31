import { useContext, useEffect, useRef, useState } from "react"
import { Helmet } from 'react-helmet'
import { Link, useSearch } from "wouter"
import { FeedCard } from "../components/feed_card"
import { useAlert } from "../components/dialog"
import { Waiting } from "../components/loading"
import { client } from "../app/runtime"
import { ProfileContext } from "../state/profile"

import { useSiteConfig } from "../hooks/useSiteConfig";
import { siteName } from "../utils/constants"
import { tryInt } from "../utils/int"
import { useTranslation } from "react-i18next";

type FeedsData = {
    size: number,
    data: any[],
    hasNext: boolean
}

type FeedType = 'all' | 'draft' | 'unlisted' | 'normal'

type FeedsMap = {
    [key in FeedType]: FeedsData
}

export function FeedsPage() {
    const { t } = useTranslation()
    const siteConfig = useSiteConfig();
    const query = new URLSearchParams(useSearch());
    const profile = useContext(ProfileContext);
    const { showAlert, AlertUI } = useAlert();
    const isAdmin = Boolean(profile?.permission);
    const rawQueryType = query.get("type") as FeedType | null;
    const effectiveType: FeedType = rawQueryType || (isAdmin ? 'all' : 'normal');
    const [listState, _setListState] = useState<FeedType>(effectiveType)
    const [status, setStatus] = useState<'loading' | 'idle'>('idle')
    const [togglingIds, setTogglingIds] = useState<Record<number, boolean>>({})
    const [feeds, setFeeds] = useState<FeedsMap>({
        all: { size: 0, data: [], hasNext: false },
        draft: { size: 0, data: [], hasNext: false },
        unlisted: { size: 0, data: [], hasNext: false },
        normal: { size: 0, data: [], hasNext: false }
    })
    const page = tryInt(1, query.get("page"))
    const limit = tryInt(siteConfig.pageSize, query.get("limit"))
    const feedListClass = siteConfig.feedLayout === "masonry" ? "wauto columns-1 gap-5 ani-show md:columns-2" : "wauto flex flex-col ani-show";
    const currentFeeds = feeds[listState] ?? { size: 0, data: [], hasNext: false };
    const currentFeedData = Array.isArray(currentFeeds.data) ? currentFeeds.data : [];
    const ref = useRef("")
    function fetchFeeds(type: FeedType) {
        client.feed.list({
            page: page,
            limit: limit,
            type: type
        }).then(({ data }) => {
            if (data) {
                setFeeds((prev) => ({
                    ...prev,
                    [type]: data
                }))
                setStatus('idle')
            }
        })
    }
    async function handleToggleVisibility(feedId: number, currentlyDraft: boolean) {
        if (togglingIds[feedId]) return;
        const nextDraft = !currentlyDraft;
        setTogglingIds((prev) => ({ ...prev, [feedId]: true }));
        try {
            const { error } = await client.feed.update(feedId, {
                draft: nextDraft,
                listed: true,
                ...(nextDraft ? {} : { publishAt: 0 }),
            });
            if (error) {
                showAlert(error.value as string);
                return;
            }
            setFeeds((prev) => {
                const current = prev[listState];
                if (!current) return prev;
                if (listState === 'all') {
                    return {
                        ...prev,
                        [listState]: {
                            ...current,
                            data: current.data.map((item: any) =>
                                item.id === feedId
                                    ? {
                                        ...item,
                                        draft: nextDraft ? 1 : 0,
                                        listed: 1,
                                        publishAt: nextDraft ? item.publishAt : null,
                                    }
                                    : item
                            ),
                        },
                    };
                }
                const nextData = current.data.filter((item: any) => item.id !== feedId);
                return {
                    ...prev,
                    [listState]: {
                        ...current,
                        size: Math.max(0, current.size - (current.data.length - nextData.length)),
                        data: nextData,
                    },
                };
            });
        } finally {
            setTogglingIds((prev) => {
                const next = { ...prev };
                delete next[feedId];
                return next;
            });
        }
    }
    useEffect(() => {
        const key = `${query.get("page")} ${effectiveType} ${limit}`
        if (ref.current == key) return
        if (effectiveType !== listState) {
            _setListState(effectiveType)
        }
        setStatus('loading')
        fetchFeeds(effectiveType)
        ref.current = key
    }, [limit, query.get("page"), rawQueryType, isAdmin])
    const pageHeading =
        listState === 'draft'
            ? t('draft_bin')
            : listState === 'unlisted'
                ? t('unlisted')
                : t('article.title');
    const paginationTypeParam = rawQueryType ? `type=${listState}&` : '';
    return (
        <>
            <Helmet>
                <title>{`${t('article.title')} - ${siteConfig.name}`}</title>
                <meta property="og:site_name" content={siteName} />
                <meta property="og:title" content={t('article.title')} />
                <meta property="og:image" content={siteConfig.avatar} />
                <meta property="og:type" content="article" />
                <meta property="og:url" content={document.URL} />
            </Helmet>
            <Waiting for={feeds.all.size + feeds.draft.size + feeds.normal.size + feeds.unlisted.size > 0 || status === 'idle'}>
                <main className="w-full flex flex-col justify-center items-center mb-8">
                    <div className="wauto text-start text-black dark:text-white py-4 text-4xl font-bold">
                        <p>
                            {pageHeading}
                        </p>
                        <div className="flex flex-row justify-between">
                            <p className="text-sm mt-4 text-neutral-500 font-normal">
                                {t('article.total$count', { count: currentFeeds.size })}
                            </p>
                            {isAdmin &&
                                <div className="flex flex-row space-x-4">
                                    <Link href={listState === 'normal' ? '/' : '/?type=normal'} className={`text-sm mt-4 text-neutral-500 font-normal ${listState === 'normal' ? "text-theme" : ""}`}>
                                        {t('visible.public_only')}
                                    </Link>
                                    <Link href={listState === 'draft' ? '/' : '/?type=draft'} className={`text-sm mt-4 text-neutral-500 font-normal ${listState === 'draft' ? "text-theme" : ""}`}>
                                        {t('draft_bin')}
                                    </Link>
                                    <Link href={listState === 'unlisted' ? '/' : '/?type=unlisted'} className={`text-sm mt-4 text-neutral-500 font-normal ${listState === 'unlisted' ? "text-theme" : ""}`}>
                                        {t('unlisted')}
                                    </Link>
                                </div>
                            }
                        </div>
                    </div>
                    <Waiting for={status === 'idle'}>
                        <div className={feedListClass}>
                            {currentFeedData.map(({ id, ...feed }: any) => (
                                <FeedCard
                                    key={id}
                                    id={id}
                                    {...feed}
                                    togglingVisibility={Boolean(togglingIds[Number(id)])}
                                    onToggleVisibility={
                                        isAdmin
                                            ? () => handleToggleVisibility(Number(id), feed.draft === 1)
                                            : undefined
                                    }
                                />
                            ))}
                        </div>
                        <div className="wauto flex flex-row items-center mt-4 ani-show">
                            {page > 1 &&
                                <Link href={`/?${paginationTypeParam}page=${(page - 1)}`}
                                    className={`text-sm font-normal rounded-full px-4 py-2 text-white bg-theme`}>
                                    {t('previous')}
                                </Link>
                            }
                            <div className="flex-1" />
                            {currentFeeds.hasNext &&
                                <Link href={`/?${paginationTypeParam}page=${(page + 1)}`}
                                    className={`text-sm font-normal rounded-full px-4 py-2 text-white bg-theme`}>
                                    {t('next')}
                                </Link>
                            }
                        </div>
                    </Waiting>
                </main>
            </Waiting>
            <AlertUI />
        </>
    )
}
