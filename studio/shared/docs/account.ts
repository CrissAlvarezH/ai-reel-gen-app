// Mi cuenta (a project's account/<user>/<reel>/) as rules on the files alone: each reel's row (its state, engagement,
// Instagram's own numbers, what the search looks in), the account's numbers (median, engagement, the best ones), the
// table (search, filters, order, pages) and a reel's card. The app's server/account.ts reads the files around them and
// keeps the table in the studio's index (server/projects-index.ts: own_reels, the same filters in SQL); the account's
// web reads the synced files and filters here (it copies shared/docs/ as it is).
import type {CloudReelMetrics, OwnReel, OwnReelCard, OwnReelList, ReelAnalysis, ReelTranscript} from '../types.ts';
import {DURATIONS, USER, inDuration, median, metaFields, norm, sheetsOf, strs} from './inspiration.ts';

export {USER};
export const CODE = /^[A-Za-z0-9_-]{5,40}$/;
export const FILE = /^(thumb|hook|sheet_\d{2})\.jpg$/; // what the page shows of a reel
export const TOP = 3; // "Los que mejor van"
const STATES = ['ready', 'unanalysed', 'error'] as const;
const SORTS = ['posted', 'views', 'ratio', 'likes', 'comments', 'engagement', 'duration', 'wps', 'saves', 'shares', 'reach', 'retention', 'skipRate'] as const;

export const configPath = 'config/account.json';
export const accountPath = (u: string) => `account/${u}/account.json`;
export const reelPath = (u: string, c: string, f: string) => `account/${u}/${c}/${f}`;

// reel.json: what the scraper said of it (the app keeps Instagram's expiring links too).
export type ReelFile = {code?: string; url?: string; caption?: string; posted?: string | null; views?: number | null; likes?: number | null; comments?: number | null; duration?: number | null; music?: string | null; metricsAt?: number; added?: number; error?: string | null};
// insights.json: Instagram's own numbers, through his Reel Studio account.
export type InsightsFile = {metrics?: Partial<CloudReelMetrics>; at?: number};
// A reel's files, wherever they are read from. files: the names in its folder.
export type OwnFiles = {reel: ReelFile; analysis: ReelAnalysis | null; transcript: ReelTranscript | null; insights: InsightsFile | null; hashtags?: string[]; files: ReadonlySet<string>};
// One reel as the table has it: the page's row, plus what the search looks in.
export type OwnRow = OwnReel & {search: string};

// "@user", "user" or the profile's link: the account, or null.
export function usernameOf(raw: unknown) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  const m = s.match(/instagram\.com\/([A-Za-z0-9._]{1,30})\/?(?:[?#].*)?$/) ?? s.match(/^@?([A-Za-z0-9._]{1,30})$/);
  const u = m?.[1].toLowerCase();
  return u && USER.test(u) && !['p', 'reel', 'reels', 'tv', 'stories'].includes(u) ? u : null;
}

// Without its ratio (the account's median is of all of them: see withRatios).
export function ownRow(code: string, f: OwnFiles): OwnRow {
  const r = f.reel;
  const an = f.analysis;
  const t = f.transcript;
  const m = f.insights?.metrics;
  const views = r.views ?? null;
  const avgWatch = typeof m?.avgWatchMs === 'number' ? m.avgWatchMs / 1000 : null;
  const structure = Array.isArray(an?.structure) ? an.structure : [];
  const search = norm(
    [r.caption, ...(f.hashtags ?? []).map((h) => `#${h}`), r.music, t?.text, an?.topic, an?.hook?.text, an?.hook?.visual, an?.hook?.why, an?.cta, ...strs(an?.visuals), ...strs(an?.takeaways), ...structure.map((s) => s.summary)]
      .filter(Boolean)
      .join('\n'),
  );
  return {
    code,
    url: r.url ?? `https://www.instagram.com/reel/${code}/`,
    caption: r.caption ?? '',
    posted: r.posted ?? null,
    views,
    likes: r.likes ?? null,
    comments: r.comments ?? null,
    duration: r.duration ?? null,
    music: r.music ?? null,
    thumb: f.files.has('thumb.jpg'),
    ratio: null,
    engagement: views ? ((r.likes ?? 0) + (r.comments ?? 0)) / views : null,
    metricsAt: r.metricsAt ?? 0,
    video: null,
    state: r.error ? 'error' : an ? 'ready' : t && f.files.has('hook.jpg') ? 'processed' : 'pending',
    error: r.error ?? null,
    topic: an?.topic ?? null,
    hook: an?.hook?.text ?? null,
    wps: t?.wps ?? null,
    saves: m?.saves ?? null,
    shares: m?.shares ?? null,
    reach: m?.reach ?? null,
    avgWatch,
    retention: avgWatch != null && r.duration ? avgWatch / r.duration : null,
    skipRate: m?.skipRate ?? null,
    search,
  };
}

// The account's median of views (5 reels at least) and each reel's views against it.
export function withRatios(rows: OwnRow[]) {
  const med = median(rows.map((r) => r.views).filter((v): v is number => v != null));
  return {median: med, rows: rows.map((r) => ({...r, ratio: med && r.views != null ? r.views / med : null}))};
}

const strip = ({search: _, ...r}: OwnRow): OwnReel => r;
type Live = (r: OwnReel) => OwnReel; // what's going on now over what the files say

// The account's numbers and its n most viewed reels.
export function summary(rows: OwnRow[], med: number | null, live: Live = (r) => r, n = TOP) {
  const eng = rows.map((r) => r.engagement).filter((v): v is number => v != null);
  const states: Partial<Record<OwnReel['state'], number>> = {};
  for (const r of rows) states[r.state] = (states[r.state] ?? 0) + 1;
  const top = rows
    .filter((r) => r.views != null)
    .sort((a, b) => b.views! - a.views! || (b.posted ?? '').localeCompare(a.posted ?? ''))
    .slice(0, n);
  return {count: rows.length, median: med, engagement: eng.length ? eng.reduce((s, x) => s + x, 0) / eng.length : null, top: top.map((r) => live(strip(r))), states};
}

export type ListQuery = {q?: string; minRatio?: number; sinceDays?: number; dur?: (typeof DURATIONS)[number]; state?: (typeof STATES)[number]; sort?: string; desc: boolean; page: number; size: number};

// The page's query string (q, minRatio, sinceDays, dur, state, sort, desc, page, size), as the table takes it.
export function listQuery(raw: Record<string, unknown>): ListQuery {
  const n = (k: string) => (Number.isFinite(Number(raw[k])) && Number(raw[k]) > 0 ? Number(raw[k]) : undefined);
  return {
    q: typeof raw.q === 'string' ? raw.q.slice(0, 200) : undefined,
    minRatio: n('minRatio'),
    sinceDays: n('sinceDays'),
    dur: DURATIONS.find((d) => d === raw.dur),
    state: STATES.find((x) => x === raw.state),
    sort: typeof raw.sort === 'string' ? raw.sort : undefined,
    desc: raw.desc !== 'false' && raw.desc !== false,
    page: n('page') ?? 0,
    size: n('size') ?? 10,
  };
}

// One page of them, as the index answers it (missing values last, whichever the direction).
export function list(all: OwnRow[], q: ListQuery, live: Live = (r) => r, now = Date.now()): OwnReelList {
  const words = norm(q.q ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
  const since = q.sinceDays ? new Date(now - q.sinceDays * 86400_000).toISOString() : null;
  const rows = all.filter(
    (r) =>
      words.every((w) => r.search.includes(w)) &&
      (!q.minRatio || (r.ratio ?? -Infinity) >= q.minRatio) &&
      (!since || (r.posted ?? '') >= since) &&
      (!q.dur || inDuration(r.duration, q.dur)) &&
      (q.state !== 'unanalysed' || r.state === 'pending' || r.state === 'processed') &&
      (!q.state || q.state === 'unanalysed' || r.state === q.state),
  );
  const col = (SORTS as readonly string[]).includes(q.sort ?? '') ? (q.sort as (typeof SORTS)[number]) : 'posted';
  const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
  rows.sort((a, b) => {
    const x = a[col];
    const y = b[col];
    if ((x == null) !== (y == null)) return x == null ? 1 : -1;
    if (x != null && y != null && x !== y) return q.desc ? cmp(y, x) : cmp(x, y);
    return cmp(b.posted ?? '', a.posted ?? '') || cmp(a.code, b.code);
  });
  const size = Math.min(100, Math.max(1, q.size));
  const page = Math.max(0, q.page);
  return {rows: rows.slice(page * size, (page + 1) * size).map((r) => live(strip(r))), total: rows.length};
}

// Its place by views among the account's (1: the most viewed; 0: no views).
export const rankOf = (all: OwnReel[], r: OwnReel) => (r.views == null ? 0 : 1 + all.filter((x) => x.views != null && x.views > r.views!).length);

// One reel for its card: its numbers, its place, its saved metadata (meta.json, flattened like Inspiración's) and,
// once processed, its transcript, frames and analysis.
export function card(r: OwnReel, rank: number, f: {meta: unknown; transcript: ReelTranscript | null; analysis: ReelAnalysis | null; files: ReadonlySet<string>}): OwnReelCard {
  return {
    reel: r,
    rank,
    meta: f.meta && typeof f.meta === 'object' ? metaFields(f.meta as Record<string, unknown>) : null,
    transcript: f.transcript,
    analysis: f.analysis,
    files: {hook: f.files.has('hook.jpg'), sheets: sheetsOf(f.files)},
  };
}
