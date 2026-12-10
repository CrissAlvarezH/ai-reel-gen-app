// Fuentes de información (a project's sources/: sources.json, items.json and items/<id>.md) as rules on the documents
// alone: the app's server/sources.ts reads and writes the files around them (and asks agents to extract), and the
// account's web does the same on the synced documents (it copies shared/docs/ as it is). Results' text (the markdown) is
// a file of its own; these rules only say when it's written or removed.
import crypto from 'node:crypto';
import {SOURCE_ITEM_STATES, type Source, type SourceItem, type SourceItemList, type SourceItemState, type SourceLink, type SourcesView} from '../types.ts';
import {bad} from './errors.ts';

export const SOURCES_PATH = 'sources/sources.json';
export const ITEMS_PATH = 'sources/items.json';
export const markdownPath = (id: string) => `sources/items/${id}.md`;
export const MAX_MARKDOWN = 200_000;

const newId = () => crypto.randomBytes(4).toString('hex');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
// Without accents or capitals, to compare names and search.
export const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/* ───── Reading what comes in ───── */

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const urlOf = (v: unknown) => {
  const u = text(v, 2000);
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error();
    return parsed.toString();
  } catch {
    throw bad(`no es un enlace válido: «${u}» (empieza por https://)`);
  }
};
// The same page, written slightly differently (a trailing slash, #fragment, utm_ tracking, www.), is the same result.
export const sameUrl = (u: string) => {
  try {
    const p = new URL(u);
    p.hash = '';
    for (const k of [...p.searchParams.keys()]) if (k.startsWith('utm_')) p.searchParams.delete(k);
    return `${p.hostname.replace(/^www\./, '')}${p.pathname.replace(/\/+$/, '')}${p.search}`.toLowerCase();
  } catch {
    return u.trim().toLowerCase();
  }
};
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};
// A link as he writes it: "https://…", or "Etiqueta | https://…"; objects {url, label} as the API sends them.
export function linksOf(v: unknown): SourceLink[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : [];
  const out: SourceLink[] = [];
  for (const l of raw) {
    let url: unknown;
    let label = '';
    if (isObj(l)) {
      url = l.url;
      label = text(l.label, 120);
    } else if (typeof l === 'string') {
      const line = l.trim();
      if (!line) continue;
      const cut = line.lastIndexOf(' | ');
      [label, url] = cut >= 0 ? [line.slice(0, cut).trim().slice(0, 120), line.slice(cut + 3)] : ['', line];
    } else continue;
    const u = urlOf(url);
    if (!out.some((x) => sameUrl(x.url) === sameUrl(u))) out.push({url: u, label: label || hostOf(u)});
  }
  if (out.length > 50) throw bad('como mucho 50 enlaces');
  return out;
}
const stateOf = (v: unknown): SourceItemState => {
  if (!SOURCE_ITEM_STATES.includes(v as SourceItemState)) throw bad(`estado no válido: usa ${SOURCE_ITEM_STATES.join(', ')}`);
  return v as SourceItemState;
};
const tagsOf = (v: unknown) => {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const out: string[] = [];
  for (const t of raw) {
    const tag = text(t, 40).replace(/\s+/g, ' ').toLowerCase();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 12);
};
const dateOf = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const s = text(v, 40);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) throw bad(`fecha no válida: «${s}» (usa AAAA-MM-DD)`);
  return d.toISOString().slice(0, 10);
};
const nameOf = (v: unknown) => {
  const n = text(v, 80).replace(/\s+/g, ' ');
  if (!n) throw bad('ponle un nombre a la fuente');
  return n;
};

/* ───── The documents ───── */

// Forgiving of hand edits: what can't be read as a source or a result is left out. A document that can't be read at all
// (raw: the parsed document, undefined when there's none) stops here, so the next change doesn't write an empty list
// over his sources.
function readList<T>(raw: unknown, key: string, whereFrom: string, clean: (x: Record<string, unknown>) => T[]): T[] {
  if (raw === undefined) return [];
  if (!isObj(raw) || !Array.isArray(raw[key])) throw bad(`no se puede leer ${whereFrom}: arréglalo o bórralo`, 500);
  return (raw[key] as unknown[]).filter(isObj).flatMap(clean);
}
const safeLinks = (v: unknown) => {
  try {
    return linksOf(v);
  } catch {
    return [];
  }
};
export const readSources = (raw: unknown, whereFrom = SOURCES_PATH): Source[] =>
  readList(raw, 'sources', whereFrom, (s) =>
    typeof s.id !== 'string' || typeof s.name !== 'string'
      ? []
      : [
          {
            id: s.id,
            name: s.name,
            description: typeof s.description === 'string' ? s.description : '',
            instructions: typeof s.instructions === 'string' ? s.instructions : '',
            links: safeLinks(s.links),
            enabled: s.enabled !== false,
            created: Number(s.created) || 0,
            updated: Number(s.updated) || 0,
            lastRun: isObj(s.lastRun) ? {at: Number(s.lastRun.at) || 0, ok: s.lastRun.ok !== false, added: Number(s.lastRun.added) || 0, note: typeof s.lastRun.note === 'string' ? s.lastRun.note : ''} : null,
          },
        ],
  );
export const readItems = (raw: unknown, whereFrom = ITEMS_PATH): SourceItem[] =>
  readList(raw, 'items', whereFrom, (i) =>
    typeof i.id !== 'string' || typeof i.title !== 'string' || typeof i.source !== 'string'
      ? []
      : [
          {
            id: i.id,
            source: i.source,
            title: i.title,
            url: typeof i.url === 'string' ? i.url : '',
            links: safeLinks(i.links),
            summary: typeof i.summary === 'string' ? i.summary : '',
            published: typeof i.published === 'string' ? i.published : null,
            extracted: Number(i.extracted) || 0,
            tags: Array.isArray(i.tags) ? i.tags.filter((t): t is string => typeof t === 'string') : [],
            state: SOURCE_ITEM_STATES.includes(i.state as SourceItemState) ? (i.state as SourceItemState) : 'new',
          },
        ],
  );

// A source by its id or its name (without caring for accents or capitals).
export function find(sources: Source[], ref: unknown) {
  const r = norm(String(ref ?? '').trim());
  const hit = sources.find((s) => s.id === ref) ?? sources.find((s) => norm(s.name) === r);
  if (!hit) throw bad(`no existe la fuente «${String(ref)}». Hay: ${sources.map((s) => s.name).join(', ') || 'ninguna'}`, 404);
  return hit;
}
export function itemIn(items: SourceItem[], id: string) {
  const hit = items.find((i) => i.id === id);
  if (!hit) throw bad(`no existe el resultado ${id}`, 404);
  return hit;
}

/* ───── The page ───── */

export function view(sources: Source[], items: SourceItem[]): SourcesView {
  const tags = [...new Set(items.flatMap((i) => i.tags))].sort((a, b) => a.localeCompare(b, 'es'));
  return {
    sources: sources.map((s) => {
      const own = items.filter((i) => i.source === s.id);
      return {...s, items: own.length, fresh: own.filter((i) => i.state === 'new').length};
    }),
    tags,
  };
}

/* ───── Sources (each change works on the list as it is and leaves it as it should be saved) ───── */

export function addSource(all: Source[], input: Record<string, unknown>) {
  const name = nameOf(input.name);
  if (all.some((s) => norm(s.name) === norm(name))) throw bad(`ya hay una fuente «${name}»`, 409);
  const now = Date.now();
  all.push({
    id: newId(),
    name,
    description: text(input.description, 4000),
    instructions: text(input.instructions, 20000),
    links: linksOf(input.links),
    enabled: input.enabled !== false,
    created: now,
    updated: now,
    lastRun: null,
  });
}

export function editSource(all: Source[], ref: string, input: Record<string, unknown>) {
  const s = find(all, ref);
  if (input.name !== undefined) {
    const name = nameOf(input.name);
    if (all.some((x) => x !== s && norm(x.name) === norm(name))) throw bad(`ya hay una fuente «${name}»`, 409);
    s.name = name;
  }
  if (input.description !== undefined) s.description = text(input.description, 4000);
  if (input.instructions !== undefined) s.instructions = text(input.instructions, 20000);
  if (input.links !== undefined) s.links = linksOf(input.links);
  if (input.enabled !== undefined) s.enabled = input.enabled !== false;
  s.updated = Date.now();
}

// Its results go with it: the ids of those whose markdown is to be removed.
export function removeSource(all: Source[], items: SourceItem[], ref: string): string[] {
  const {id} = find(all, ref);
  const gone = items.filter((x) => x.source === id).map((x) => x.id);
  all.splice(all.findIndex((s) => s.id === id), 1);
  for (let i = items.length - 1; i >= 0; i--) if (items[i].source === id) items.splice(i, 1);
  return gone;
}

// An agent finished going through it (whether it found anything or not).
export function markRun(all: Source[], ref: string, input: Record<string, unknown>) {
  const s = find(all, ref);
  const added = Number(input.added);
  s.lastRun = {at: Date.now(), ok: input.ok !== false, added: Number.isInteger(added) && added >= 0 ? added : 0, note: text(input.note, 2000)};
}

/* ───── Results ───── */

export type ItemQuery = {q?: unknown; source?: unknown; state?: unknown; tag?: unknown; sinceDays?: unknown; sort?: unknown; desc?: unknown; page?: unknown; size?: unknown};

// The table: filtered, ordered and paged here. The search also looks in each result's text when markdownOf can read it.
export function listItems(all: SourceItem[], sources: Source[], query: ItemQuery, markdownOf: (id: string) => string = () => ''): SourceItemList {
  let rows = [...all];
  if (typeof query.source === 'string' && query.source) {
    const id = find(sources, query.source).id;
    rows = rows.filter((r) => r.source === id);
  }
  if (typeof query.state === 'string' && query.state) {
    // "pending": what he hasn't decided on yet (new or read).
    rows = query.state === 'pending' ? rows.filter((r) => r.state === 'new' || r.state === 'read') : rows.filter((r) => r.state === query.state);
  }
  if (typeof query.tag === 'string' && query.tag) rows = rows.filter((r) => r.tags.includes(query.tag as string));
  const days = Number(query.sinceDays);
  if (days > 0) {
    const since = Date.now() - days * 86_400_000;
    rows = rows.filter((r) => (r.published ? Date.parse(`${r.published}T23:59:59Z`) : r.extracted) >= since);
  }
  if (typeof query.q === 'string' && query.q.trim()) {
    const words = norm(query.q).split(/\s+/).filter(Boolean);
    const names = new Map(sources.map((s) => [s.id, s.name]));
    rows = rows.filter((r) => {
      const head = norm([r.title, r.summary, r.url, r.tags.join(' '), names.get(r.source) ?? ''].join(' '));
      if (words.every((w) => head.includes(w))) return true;
      const body = norm(`${head} ${markdownOf(r.id)}`);
      return words.every((w) => body.includes(w));
    });
  }
  // Undated results go by when they were extracted.
  const when = (r: SourceItem) => (r.published ? Date.parse(`${r.published}T12:00:00Z`) : r.extracted);
  const key = query.sort === 'extracted' ? (r: SourceItem) => r.extracted : query.sort === 'title' ? null : when;
  rows.sort((a, b) => (key ? key(a) - key(b) : a.title.localeCompare(b.title, 'es')));
  if (query.desc !== 'false' && query.desc !== false) rows.reverse();
  const size = Math.min(Math.max(Number(query.size) || 25, 1), 500);
  const page = Math.max(Number(query.page) || 0, 0);
  return {rows: rows.slice(page * size, page * size + size), total: rows.length};
}

// A result found by an agent. The same page again in the same source isn't saved twice: it says so (created: false),
// and replaces it only with update. markdown: the text to write for it (null: leave it as it is).
export function addItem(sources: Source[], items: SourceItem[], input: Record<string, unknown>) {
  const src = find(sources, input.source);
  const title = text(input.title, 300);
  if (!title) throw bad('el resultado necesita un título');
  const url = urlOf(input.url);
  const md = typeof input.markdown === 'string' ? input.markdown.slice(0, MAX_MARKDOWN) : '';
  const fields = {title, url, links: input.links === undefined ? [] : linksOf(input.links), summary: text(input.summary, 1000), published: dateOf(input.published), tags: tagsOf(input.tags)};
  const same = items.find((i) => i.source === src.id && sameUrl(i.url) === sameUrl(url));
  if (same && input.update !== true) return {result: {created: false, item: same}, markdown: null};
  if (same) {
    Object.assign(same, fields);
    return {result: {created: false, updated: true, item: same}, markdown: md || null};
  }
  const it: SourceItem = {id: newId(), source: src.id, ...fields, extracted: Date.now(), state: 'new'};
  items.push(it);
  return {result: {created: true, item: it}, markdown: md};
}

// markdown: the text to write for it (null: leave it as it is).
export function editItem(items: SourceItem[], id: string, input: Record<string, unknown>) {
  const it = itemIn(items, id);
  if (input.title !== undefined) {
    const t = text(input.title, 300);
    if (!t) throw bad('el resultado necesita un título');
    it.title = t;
  }
  if (input.url !== undefined) it.url = urlOf(input.url);
  if (input.links !== undefined) it.links = linksOf(input.links);
  if (input.summary !== undefined) it.summary = text(input.summary, 1000);
  if (input.published !== undefined) it.published = dateOf(input.published);
  if (input.tags !== undefined) it.tags = tagsOf(input.tags);
  if (input.state !== undefined) it.state = stateOf(input.state);
  return {item: it, markdown: typeof input.markdown === 'string' ? input.markdown.slice(0, MAX_MARKDOWN) : null};
}

export function removeItem(items: SourceItem[], id: string) {
  items.splice(items.indexOf(itemIn(items, id)), 1);
}
