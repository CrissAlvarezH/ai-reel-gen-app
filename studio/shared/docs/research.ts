// Investigación (a project's research/<id>/) as rules on the files alone: what a research and its options may be, each
// video's score against the rest, what the page shows of them, and Configuración (config/research.json). The app's
// server/research.ts reads and writes the files around them (and searches, analyses and reports); the account's web does
// the same on the synced files (it copies shared/docs/ as it is).
import {RESEARCH_PLATFORMS, RESEARCH_SINCE, RESEARCH_TASKS} from '../types.ts';
import type {ReelAnalysis, Research, ResearchJob, ResearchOptions, ResearchPlatform, ResearchSettings, ResearchSettingsView, ResearchTask, ResearchVideo} from '../types.ts';
import {bad} from './errors.ts';

export const ID = /^[a-f0-9]{8}$/;
export const KEY = /^(tiktok|youtube|instagram)-[A-Za-z0-9_-]{3,40}$/;
export const MAX_QUERIES = 8;
export const MAX_SECONDS = [60, 90, 180, 600] as const;
export const MAX_IG_PER_QUERY = 100;
export const PLATFORMS = RESEARCH_PLATFORMS.map((p) => p.id) as ResearchPlatform[];
// The files of a video the page shows (thumb, hook, frames).
export const FILE = /^(thumb|hook|sheet_\d{2})\.jpg$/;

export const SETTINGS_PATH = 'config/research.json';
export const researchPath = (id: string) => `research/${id}/research.json`;
export const videoPath = (id: string, key: string, file: string) => `research/${id}/videos/${key}/${file}`;
// A synced path's research and video (the key and the file), or null.
export function pathParts(p: string): {id: string; key: string | null; file: string} | null {
  const m = /^research\/([^/]+)\/(?:videos\/([^/]+)\/)?([^/]+)$/.exec(p);
  if (!m || !ID.test(m[1]) || (m[2] !== undefined && !KEY.test(m[2]))) return null;
  return {id: m[1], key: m[2] ?? null, file: m[3]};
}

// research.json: the research without what's computed when it's read (its job and counts).
export type ResearchFile = Pick<Research, 'id' | 'topic' | 'queries' | 'options' | 'created' | 'searched' | 'runs' | 'report' | 'error'>;
// What every video's reel.json has (the app keeps more: what tools/inspiration.py downloads it from).
export type VideoFile = Pick<ResearchVideo, 'key' | 'platform' | 'id' | 'url' | 'author' | 'authorName' | 'followers' | 'title' | 'posted' | 'duration' | 'views' | 'likes' | 'comments' | 'shares' | 'saves' | 'region' | 'queries' | 'relevant' | 'reason'> & {added: number; error?: string | null};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const readResearch = (raw: unknown): ResearchFile | null => (isObj(raw) && typeof raw.id === 'string' && typeof raw.topic === 'string' && Array.isArray(raw.queries) && isObj(raw.options) ? (raw as ResearchFile) : null);
export const readVideo = (raw: unknown): VideoFile | null => (isObj(raw) && typeof raw.key === 'string' && KEY.test(raw.key) && typeof raw.platform === 'string' ? (raw as VideoFile) : null);

/* ───── Creating and editing ───── */

export const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
export function cleanQueries(v: unknown) {
  if (!Array.isArray(v)) throw bad('las búsquedas deben ser una lista');
  const qs = [...new Set(v.map((q) => text(q, 80)).filter(Boolean))];
  if (!qs.length) throw bad('escribe al menos una búsqueda');
  if (qs.length > MAX_QUERIES) throw bad(`como mucho ${MAX_QUERIES} búsquedas`);
  return qs;
}
export function cleanOptions(v: unknown, was: ResearchOptions): ResearchOptions {
  const o = isObj(v) ? v : {};
  const platforms = o.platforms === undefined ? was.platforms : Array.isArray(o.platforms) ? PLATFORMS.filter((p) => (o.platforms as unknown[]).includes(p)) : [];
  if (!platforms.length) throw bad('elige al menos una plataforma');
  const sinceDays = o.sinceDays === undefined ? was.sinceDays : Number(o.sinceDays);
  if (!(RESEARCH_SINCE as readonly number[]).includes(sinceDays)) throw bad(`antigüedad no válida: ${RESEARCH_SINCE.join(', ')} días (0: sin límite)`);
  const maxSeconds = o.maxSeconds === undefined ? was.maxSeconds : Number(o.maxSeconds);
  if (!(MAX_SECONDS as readonly number[]).includes(maxSeconds)) throw bad(`duración máxima no válida: ${MAX_SECONDS.join(', ')} s`);
  const perQuery = o.perQuery === undefined ? was.perQuery : Number(o.perQuery);
  if (!Number.isInteger(perQuery) || perQuery < 5 || perQuery > MAX_IG_PER_QUERY) throw bad(`de 5 a ${MAX_IG_PER_QUERY} reels de Instagram por búsqueda`);
  const country = o.country === undefined ? was.country : typeof o.country === 'string' && /^[a-z]{2}$/i.test(o.country.trim()) ? o.country.trim().toUpperCase() : null;
  return {platforms, sinceDays, maxSeconds, perQuery, country};
}

// The defaults: the platforms whose key is set (all if none), the last 3 months, up to 3 minutes.
export function defaults(ready: Record<ResearchPlatform, boolean>): ResearchOptions {
  const on = PLATFORMS.filter((p) => ready[p]);
  return {platforms: on.length ? on : PLATFORMS, sinceDays: 90, maxSeconds: 180, perQuery: 30, country: null};
}

// A new research's file: the topic as its only search unless they were given (then nobody proposes them).
export function newResearch(id: string, input: unknown, ready: Record<ResearchPlatform, boolean>, now = Date.now()): {research: ResearchFile; propose: boolean} {
  const i = isObj(input) ? input : {};
  const topic = text(i.topic, 200);
  if (!topic) throw bad('escribe el tema que quieres investigar');
  const given = i.queries === undefined ? null : cleanQueries(i.queries);
  const options = cleanOptions(i, defaults(ready));
  return {research: {id, topic, queries: given ?? [topic], options, created: now, searched: null, runs: [], report: null, error: null}, propose: !given};
}

// Once searched, its searches and options are what its videos came from: to change them, a copy (a new one with them).
export function edit(r: ResearchFile, input: unknown): ResearchFile {
  const i = isObj(input) ? input : {};
  if (r.searched) throw bad('ya se buscó y no cambia: para cambiarla, duplícala en una nueva', 409);
  const topic = i.topic === undefined ? r.topic : text(i.topic, 200);
  if (!topic) throw bad('escribe el tema que quieres investigar');
  return {...r, topic, queries: i.queries === undefined ? r.queries : cleanQueries(i.queries), options: cleanOptions(i.options ?? {}, r.options)};
}

// He says a video is (or isn't) for his audience: it enters (or leaves) the ranking.
export function setRelevant<V extends VideoFile>(v: V, relevant: unknown): V {
  if (typeof relevant !== 'boolean') throw bad('relevant debe ser true o false');
  return {...v, relevant, reason: relevant === v.relevant ? v.reason : relevant ? 'marcado a mano como útil' : 'marcado a mano como no útil'};
}

/* ───── Score ───── */

const DAY = 86_400_000;
type Scored = Pick<VideoFile, 'key' | 'views' | 'posted' | 'followers' | 'likes' | 'comments' | 'shares' | 'saves' | 'relevant'>;
const metricsOf = (v: Scored, now: number) => {
  const views = v.views;
  const days = v.posted ? Math.max(1, (now - Date.parse(v.posted)) / DAY) : null;
  const inter = [v.likes, v.comments, v.shares, v.saves].reduce<number>((s, x) => s + (x ?? 0), 0);
  return {
    views,
    ratio: views != null && v.followers ? views / v.followers : null,
    perDay: views != null && days ? views / days : null,
    engagement: views ? inter / views : null,
  };
};
// What each one weighs in the score; one a video lacks (followers, outside TikTok) leaves its weight to the rest.
const WEIGHTS = {views: 0.25, perDay: 0.35, ratio: 0.2, engagement: 0.2} as const;

// Every video with its metrics and its score against the relevant ones of the research (or all, if none is yet).
export function score<V extends Scored>(list: V[], now = Date.now()) {
  const m = new Map(list.map((v) => [v.key, metricsOf(v, now)]));
  const pool = list.filter((v) => v.relevant !== false && v.views != null);
  const sorted = Object.fromEntries(
    (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).map((k) => [k, pool.map((v) => m.get(v.key)![k]).filter((x): x is number => x != null).sort((a, b) => a - b)]),
  ) as Record<keyof typeof WEIGHTS, number[]>;
  // The share of the others in the pool below x (ties count half); self: x is one of them, so it doesn't count itself.
  const pct = (xs: number[], x: number, self: boolean) => {
    const others = xs.length - (self ? 1 : 0);
    if (others < 1) return 0.5;
    let below = 0;
    let same = 0;
    for (const y of xs) if (y < x) below++;
    else if (y === x) same++;
    return (below + (same - (self ? 1 : 0)) / 2) / others;
  };
  const inPool = new Set(pool.map((v) => v.key));
  return list.map((v) => {
    const x = m.get(v.key)!;
    let sum = 0;
    let weight = 0;
    for (const k of Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]) {
      const val = x[k];
      if (val == null || !sorted[k].length) continue;
      sum += WEIGHTS[k] * pct(sorted[k], val, inPool.has(v.key));
      weight += WEIGHTS[k];
    }
    return {v, ratio: x.ratio, perDay: x.perDay, engagement: x.engagement, score: weight && v.views != null ? Math.round((100 * sum) / weight) : null};
  });
}

/* ───── Reading ───── */

// What the page needs to know of a video's files, wherever they are.
export type VideoFiles = {analysis: ReelAnalysis | null; thumb: boolean; processed: boolean; busy?: 'processing' | 'analyzing'};

export function view(v: VideoFile, s: {ratio: number | null; perDay: number | null; engagement: number | null; score: number | null}, f: VideoFiles): ResearchVideo {
  return {
    key: v.key,
    platform: v.platform,
    id: v.id,
    url: v.url,
    author: v.author,
    authorName: v.authorName,
    followers: v.followers,
    title: v.title,
    posted: v.posted,
    duration: v.duration,
    views: v.views,
    likes: v.likes,
    comments: v.comments,
    shares: v.shares,
    saves: v.saves,
    region: v.region,
    queries: v.queries,
    relevant: v.relevant,
    reason: v.reason,
    ...s,
    thumb: f.thumb,
    state: f.busy ?? (v.error ? 'error' : f.analysis ? 'ready' : f.processed ? 'processed' : 'pending'),
    error: v.error ?? null,
    analysis: f.analysis,
  };
}

// The research's videos, best first (those without a score last).
export function scored(list: VideoFile[], files: (key: string) => VideoFiles, now = Date.now()) {
  return score(list, now)
    .map(({v, ...s}) => view(v, s, files(v.key)))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.views ?? 0) - (a.views ?? 0));
}

export const summary = (r: ResearchFile, list: Pick<VideoFile, 'relevant'>[], analysed: number, job: ResearchJob | null): Research => ({
  ...r,
  job,
  counts: {videos: list.length, relevant: list.filter((v) => v.relevant !== false).length, analysed},
});

/* ───── Configuración: the model and effort of each of the agent's tasks, per project ───── */

// The agent in Ajustes, with what it offers (the app's agentCli; on the web, what his computer reported).
export type ResearchAgent = {id: string; label: string; models: {id: string; label: string; efforts: string[]}[]};
export const TIER: Record<ResearchTask, 'fast' | 'smart'> = {queries: 'fast', relevance: 'fast', analysis: 'smart', report: 'smart'};

export function readSettings(raw: unknown): ResearchSettings {
  const r = (isObj(raw) ? raw : {}) as Record<string, {model?: unknown; effort?: unknown} | undefined>;
  return Object.fromEntries(RESEARCH_TASKS.map((t) => [t, {model: typeof r[t]?.model === 'string' ? r[t]!.model : '', effort: typeof r[t]?.effort === 'string' ? r[t]!.effort : ''}])) as ResearchSettings;
}

// What '' runs a task on: Haiku for the quick ones and Sonnet for the analyses, with Claude.
function defaultLabel(agent: ResearchAgent, task: ResearchTask) {
  const tier = agent.id === 'claude' ? agent.models.find((m) => m.id === (TIER[task] === 'fast' ? 'haiku' : 'sonnet')) : undefined;
  return tier ? `Predeterminado (${tier.label})` : (agent.models.find((m) => m.id === '')?.label ?? 'Predeterminado');
}

export const settingsView = (raw: unknown, agent: ResearchAgent): ResearchSettingsView => ({
  agent: agent.label,
  settings: readSettings(raw),
  models: agent.models.map((m) => ({id: m.id, label: m.label, efforts: m.efforts})),
  defaults: Object.fromEntries(RESEARCH_TASKS.map((t) => [t, defaultLabel(agent, t)])) as Record<ResearchTask, string>,
});

export function setSettings(raw: unknown, input: unknown, agent: ResearchAgent): ResearchSettings {
  const i = (isObj(input) ? input : {}) as Record<string, {model?: unknown; effort?: unknown} | undefined>;
  const s = readSettings(raw);
  for (const t of RESEARCH_TASKS) {
    const x = i[t];
    if (!x) continue;
    const model = typeof x.model === 'string' ? x.model : s[t].model;
    const m = agent.models.find((y) => y.id === model);
    if (!m) throw bad(`${agent.label} no tiene ese modelo`);
    const effort = typeof x.effort === 'string' ? x.effort : '';
    if (effort && !m.efforts.includes(effort)) throw bad(`${m.label} no tiene ese nivel de esfuerzo`);
    s[t] = {model, effort};
  }
  return s;
}
