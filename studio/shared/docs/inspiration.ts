// Inspiración (a project's inspiration/<account>/<reel>/) as rules on the files alone: what the page shows of a reel,
// its account's median, and the reels table (search, filters, order, pages). The app's server/inspiration.ts reads the
// files around them and keeps the table in the studio's index (server/inspiration-index.ts, the same filters in SQL);
// the account's web reads the synced files and filters here (it copies shared/docs/ as it is).
import {BEAT_TAGS, type InspirationList, type InspirationReel, type InspirationRow, type ReelAnalysis, type ReelTranscript} from '../types.ts';

export const USER = /^[a-z0-9._]{1,30}$/; // Instagram usernames (lowercased)
export const CODE = /^[A-Za-z0-9_-]{5,40}$/;
export const FILE = /^(thumb|hook|sheet_\d{2})\.jpg$/; // what the page shows of a reel
export const MIN_FOR_MEDIAN = 5;
export const DURATIONS = ['short', 'mid', 'long', 'xl'] as const;
const STATES = ['ready', 'unanalysed', 'error'] as const;
const SORTS = ['posted', 'views', 'ratio', 'likes', 'comments', 'duration', 'wps'] as const;

export const accountPath = (u: string) => `inspiration/${u}/account.json`;
export const reelPath = (u: string, c: string, f: string) => `inspiration/${u}/${c}/${f}`;

// reel.json: what the scraper said of it (the app keeps where it downloads it from too).
export type ReelFile = {
  code: string;
  url: string;
  caption: string;
  posted: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  duration: number | null;
  music: string | null;
  added: number;
  metricsAt?: number;
  error?: string | null;
};
// A reel's files, wherever they are read from. files: the names in its folder.
export type ReelFiles = {reel: ReelFile; analysis: ReelAnalysis | null; transcript: ReelTranscript | null; meta: Record<string, unknown> | null; files: ReadonlySet<string>};
type Busy = 'processing' | 'analyzing';

export function median(xs: number[]) {
  if (xs.length < MIN_FOR_MEDIAN) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Transcribed and with its frames: the agent can analyse it.
const processed = (f: ReelFiles) => f.files.has('transcript.json') && f.files.has('hook.jpg');
export const stateOf = (f: ReelFiles): 'pending' | 'processed' | 'ready' | 'error' => (f.reel.error ? 'error' : f.analysis ? 'ready' : processed(f) ? 'processed' : 'pending');
export const sheetsOf = (files: ReadonlySet<string>) => [...files].filter((x) => /^sheet_\d{2}\.jpg$/.test(x)).sort();

// The saved metadata the page lists: text, numbers, yes/no and lists of text, objects one level deep
// (musicInfo.song_name…). Left out: what the page already shows, Instagram's links (they expire) and
// lists of objects (comments, tagged users: in meta.json for the agent).
const SHOWN = new Set(['caption', 'url', 'inputUrl', 'videoUrl', 'displayUrl', 'images', 'shortCode']);
export function metaFields(raw: Record<string, unknown>) {
  const out: Record<string, string | number | boolean | string[]> = {};
  const put = (k: string, v: unknown) => {
    if (typeof v === 'string') {
      if (v && !/^https?:\/\//.test(v)) out[k] = v.slice(0, 500);
    } else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) out[k] = (v as string[]).filter((x) => !/^https?:\/\//.test(x)).slice(0, 50);
  };
  for (const [k, v] of Object.entries(raw)) {
    if (SHOWN.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v)) put(`${k}.${k2}`, v2);
    else put(k, v);
  }
  return out;
}

// A whole reel, for its card. fetched: its account's last scan (older reels read their metrics then).
export function reelView(u: string, c: string, f: ReelFiles, med: number | null, o: {busy?: Busy; refreshing?: boolean; fetched?: number | null} = {}): InspirationReel {
  const r = f.reel;
  return {
    account: u,
    code: c,
    url: r.url,
    caption: r.caption,
    posted: r.posted,
    views: r.views,
    likes: r.likes,
    comments: r.comments,
    duration: r.duration,
    music: r.music,
    ratio: med && r.views != null ? r.views / med : null,
    files: {thumb: f.files.has('thumb.jpg'), hook: f.files.has('hook.jpg'), sheets: sheetsOf(f.files)},
    transcript: f.transcript,
    analysis: f.analysis,
    state: o.busy ?? stateOf(f),
    error: r.error ?? null,
    added: r.added,
    metricsAt: r.metricsAt ?? o.fetched ?? r.added,
    refreshing: !!o.refreshing,
    meta: f.meta && typeof f.meta === 'object' ? metaFields(f.meta) : null,
  };
}

/* ───── The table ───── */

export const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

// What the table filters and orders on, of one reel (the index's insp_reels row).
export type IndexRow = InspirationRow & {followed: boolean; caption: string; cta: string | null; beats: string[]; search: string; saved: 'pending' | 'processed' | 'ready' | 'error'};

export function indexRow(u: string, c: string, f: ReelFiles, followed: boolean, ratio: number | null, fetched: number | null): IndexRow {
  const r = f.reel;
  const an = f.analysis;
  const t = f.transcript;
  const structure = Array.isArray(an?.structure) ? an.structure : [];
  const hashtags = strs((f.meta as {hashtags?: unknown} | null)?.hashtags);
  const search = norm(
    [r.caption, t?.text, an?.topic, an?.hook?.text, an?.hook?.visual, an?.hook?.why, an?.cta, ...strs(an?.visuals), ...strs(an?.takeaways), ...structure.map((s) => s.summary), ...hashtags.map((h) => `#${h}`), r.music]
      .filter(Boolean)
      .join('\n'),
  );
  const saved = stateOf(f);
  return {
    account: u,
    code: c,
    url: r.url,
    title: an?.topic || r.caption?.split('\n')[0] || c,
    hook: an?.hook?.text ?? null,
    posted: r.posted,
    views: r.views,
    likes: r.likes,
    comments: r.comments,
    duration: r.duration,
    ratio,
    wps: t?.wps ?? null,
    state: saved,
    saved,
    error: r.error ?? null,
    thumb: f.files.has('thumb.jpg'),
    metricsAt: r.metricsAt ?? fetched ?? r.added,
    followed,
    caption: r.caption ?? '',
    cta: an?.cta ?? null,
    beats: structure.map((s) => String(s.tag)),
    search,
  };
}

export type ListQuery = {
  scope: string; // 'all', 'loose' (accounts not followed) or one account
  q?: string;
  account?: string;
  minRatio?: number;
  minViews?: number;
  sinceDays?: number;
  dur?: (typeof DURATIONS)[number];
  beat?: string;
  cta?: 'yes' | 'no';
  state?: (typeof STATES)[number];
  sort?: string;
  desc: boolean;
  page: number;
  size: number;
};

// The page's query string, as the table takes it.
export function listQuery(scope: string, raw: Record<string, unknown>): ListQuery {
  const s = (k: string) => (typeof raw[k] === 'string' && raw[k] ? (raw[k] as string) : undefined);
  const n = (k: string) => (Number.isFinite(Number(raw[k])) && Number(raw[k]) > 0 ? Number(raw[k]) : undefined);
  const pick = <T extends string>(k: string, xs: readonly T[]) => (xs.includes(raw[k] as T) ? (raw[k] as T) : undefined);
  const account = s('account')?.toLowerCase();
  return {
    scope,
    q: s('q')?.slice(0, 200),
    account: account && USER.test(account) ? account : undefined,
    minRatio: n('minRatio'),
    minViews: n('minViews'),
    sinceDays: n('sinceDays'),
    dur: pick('dur', DURATIONS),
    beat: pick('beat', BEAT_TAGS),
    cta: pick('cta', ['yes', 'no'] as const),
    state: pick('state', STATES),
    sort: s('sort'),
    desc: raw.desc !== 'false' && raw.desc !== false,
    page: n('page') ?? 0,
    size: n('size') ?? 10,
  };
}

export const inDuration = (d: number | null, k: (typeof DURATIONS)[number]) => d != null && {short: d < 30, mid: d >= 30 && d < 60, long: d >= 60 && d < 90, xl: d >= 90}[k];

// One page of the table, as the index answers it: busy overlays what's running now on each reel's saved state.
export function list(all: IndexRow[], q: ListQuery, busy: (account: string, code: string) => Busy | undefined = () => undefined, now = Date.now()): InspirationList {
  const inScope = all.filter((r) => (q.scope === 'loose' ? !r.followed : q.scope === 'all' || r.account === q.scope));
  const words = norm(q.q ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
  const since = q.sinceDays ? new Date(now - q.sinceDays * 86400_000).toISOString() : null;
  const rows = inScope.filter(
    (r) =>
      (!q.account || q.scope !== 'all' || r.account === q.account) &&
      words.every((w) => r.search.includes(w)) &&
      (!q.minRatio || (r.ratio ?? -Infinity) >= q.minRatio) &&
      (!q.minViews || (r.views ?? -Infinity) >= q.minViews) &&
      (!since || (r.posted ?? '') >= since) &&
      (!q.dur || inDuration(r.duration, q.dur)) &&
      (!q.beat || r.beats.includes(q.beat)) &&
      (q.cta !== 'yes' || !!r.cta) &&
      (q.cta !== 'no' || (r.saved === 'ready' && !r.cta)) &&
      (q.state !== 'ready' || r.saved === 'ready') &&
      (q.state !== 'unanalysed' || r.saved === 'pending' || r.saved === 'processed') &&
      (q.state !== 'error' || r.saved === 'error'),
  );
  const col = (SORTS as readonly string[]).includes(q.sort ?? '') ? (q.sort as (typeof SORTS)[number]) : 'posted';
  const val = (r: IndexRow) => r[col];
  const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
  rows.sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if ((x == null) !== (y == null)) return x == null ? 1 : -1; // empty last, either way
    if (x != null && y != null && x !== y) return q.desc ? cmp(y, x) : cmp(x, y);
    return cmp(b.posted ?? '', a.posted ?? '') || cmp(a.code, b.code);
  });
  const size = Math.min(100, Math.max(1, q.size));
  const page = Math.max(0, q.page);
  const counts: InspirationList['counts'] = {};
  for (const r of inScope) counts[r.saved] = (counts[r.saved] ?? 0) + 1;
  return {
    rows: rows.slice(page * size, (page + 1) * size).map((r) => ({
      account: r.account,
      code: r.code,
      url: r.url,
      title: r.title,
      hook: r.hook,
      posted: r.posted,
      views: r.views,
      likes: r.likes,
      comments: r.comments,
      duration: r.duration,
      ratio: r.ratio,
      wps: r.wps,
      state: busy(r.account, r.code) ?? r.state,
      error: r.error,
      thumb: r.thumb,
      metricsAt: r.metricsAt,
    })),
    total: rows.length,
    counts,
    accounts: q.scope === 'all' ? [...new Set(all.map((r) => r.account))].sort() : [],
  };
}
