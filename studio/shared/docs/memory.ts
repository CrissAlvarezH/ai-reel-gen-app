// Memoria de las automatizaciones (a project's automation-memory/<automation>.json) as rules on the document alone:
// what an entry may be and how the page and the agents add, edit and remove them. The app's server/automation-memory.ts
// reads and writes the file around them (and keeps the index for the agents' searches); the account's web does the
// same on the synced document (it copies shared/docs/ as it is). Every function works on a copy and returns it.
import crypto from 'node:crypto';
import {MEMORY_KINDS, type AutomationMemory, type MemoryEntry, type MemoryInput, type MemoryKind} from '../types.ts';
import {bad} from './errors.ts';

export const MAX_TEXT = 2000;
const MAX_KEY = 200;
export const MAX_ENTRIES = 5000;
export const KEEP_RUNS = 300; // run summaries kept (the oldest unpinned ones go)

export const memoryPath = (automation: string) => `automation-memory/${automation}.json`;
const newId = () => crypto.randomBytes(4).toString('hex');
// Case and accents aside, like the studio's index.
const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const sameKey = (a: string, b: string) => norm(a.trim()) === norm(b.trim());

const valid = (e: unknown): e is MemoryEntry => {
  const x = e as MemoryEntry;
  return !!x && typeof x === 'object' && typeof x.id === 'string' && MEMORY_KINDS.includes(x.kind) && typeof x.text === 'string';
};

// The entries of a file's contents (undefined: there's no file). strict, before a change: a file that's there but can't
// be read stops it, so its entries aren't written over. whereFrom: how to name it in the error.
export function readEntries(raw: unknown, strict = false, whereFrom = 'la memoria'): MemoryEntry[] {
  const entries = (raw as {entries?: unknown} | null | undefined)?.entries;
  if (strict && raw !== undefined && !Array.isArray(entries)) throw bad(`no se puede leer ${whereFrom}: arregla o borra el archivo`, 500);
  return Array.isArray(entries) ? entries.filter(valid).map((e) => ({...e})) : [];
}

// What the file holds; null: no entries, the file goes.
export const toDoc = (entries: MemoryEntry[]) => (entries.length ? {entries} : null);

const newest = (a: MemoryEntry, b: MemoryEntry) => b.updated - a.updated;
// Newest first; on a tie, the one written last (the file keeps the order they were written in).
export const view = (entries: MemoryEntry[]): AutomationMemory => ({entries: [...entries].reverse().sort(newest)});

export const check = (entries: MemoryEntry[], key: string) => {
  if (!key.trim()) throw bad('falta la clave');
  return entries.find((e) => e.kind === 'done' && e.key && sameKey(e.key, key)) ?? null;
};

const text = (v: unknown) => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t || t.length > MAX_TEXT) throw bad(`cada entrada lleva un texto de hasta ${MAX_TEXT} caracteres`);
  return t;
};
const keyOf = (v: unknown) => {
  if (typeof v !== 'string') throw bad('la clave es un texto');
  const k = v.trim();
  if (k.length > MAX_KEY) throw bad(`la clave admite hasta ${MAX_KEY} caracteres`);
  return k;
};
const writable = (v: unknown): Exclude<MemoryKind, 'run'> => {
  if (v === 'note' || v === 'pending' || v === 'done') return v;
  throw bad('el tipo es note, pending o done (las ejecuciones las anota el studio)');
};

// A done entry whose key is already there updates that one: one entry per key.
export function add(current: MemoryEntry[], input: MemoryInput, by: MemoryEntry['by'], run?: string, now = Date.now()) {
  const entries = current.map((e) => ({...e}));
  const kind = writable(input.kind);
  const fields: Partial<MemoryEntry> = {text: text(input.text)};
  if (input.key !== undefined && input.key !== null) {
    if (kind !== 'done') throw bad('la clave es solo para los hechos (done)');
    const k = keyOf(input.key);
    if (k) fields.key = k;
  }
  if (input.pinned !== undefined) {
    if (kind !== 'done') throw bad('solo se fijan los hechos y las ejecuciones');
    fields.pinned = input.pinned === true;
  }
  const same = kind === 'done' && fields.key ? entries.find((e) => e.kind === 'done' && e.key && sameKey(e.key, fields.key!)) : undefined;
  if (same) {
    Object.assign(same, fields, {by, updated: now}, run ? {run} : {});
    if (!same.pinned) delete same.pinned;
    return {entries, entry: same, existed: true};
  }
  if (entries.length >= MAX_ENTRIES) throw bad(`la memoria está llena (${MAX_ENTRIES} entradas): borra o resume algunas`, 409);
  const entry: MemoryEntry = {id: newId(), kind, ...fields, text: fields.text!, by, ...(run ? {run} : {}), created: now, updated: now};
  if (!entry.pinned) delete entry.pinned;
  entries.push(entry);
  return {entries, entry, existed: false};
}

const found = (entries: MemoryEntry[], id: string) => {
  const e = entries.find((x) => x.id === id);
  if (!e) throw bad('esa entrada de la memoria no existe', 404);
  return e;
};

// text, key ('' clears it), pinned, closed (a pending: true resolves it, false opens it again) and kind (not to or from run).
export function edit(current: MemoryEntry[], id: string, input: MemoryInput, by: MemoryEntry['by'], now = Date.now()) {
  const entries = current.map((e) => ({...e}));
  const e = found(entries, id);
  const kind = input.kind === undefined ? e.kind : e.kind === 'run' ? (input.kind === 'run' ? 'run' : writable('run')) : writable(input.kind);
  if (input.text !== undefined) e.text = text(input.text);
  if (kind !== 'done') delete e.key;
  if (input.key !== undefined && input.key !== null) {
    if (kind !== 'done') throw bad('la clave es solo para los hechos (done)');
    const k = keyOf(input.key);
    if (k && entries.some((x) => x !== e && x.kind === 'done' && x.key && sameKey(x.key, k))) throw bad(`ya hay un hecho con la clave «${k}»`, 409);
    if (k) e.key = k;
    else delete e.key;
  }
  if (input.pinned !== undefined) {
    if (kind !== 'done' && kind !== 'run') throw bad('solo se fijan los hechos y las ejecuciones');
    if (input.pinned === true) e.pinned = true;
    else delete e.pinned;
  } else if (kind !== 'done' && kind !== 'run') delete e.pinned;
  if (input.closed !== undefined) {
    if (kind !== 'pending') throw bad('solo se resuelven los pendientes');
    if (input.closed === true) e.closed = e.closed ?? now;
    else delete e.closed;
  } else if (kind !== 'pending') delete e.closed;
  e.kind = kind;
  e.by = by;
  e.updated = now;
  return {entries, entry: e};
}

export function remove(entries: MemoryEntry[], id: string) {
  found(entries, id);
  return entries.filter((e) => e.id !== id);
}

// The studio's summary of a run, when it ends. The oldest unpinned ones go past KEEP_RUNS.
export function logRun(current: MemoryEntry[], run: string, summary: string, now = Date.now()) {
  const entries = [...current, {id: newId(), kind: 'run' as const, text: summary.slice(0, MAX_TEXT), by: 'studio' as const, run, created: now, updated: now}];
  const runs = entries.filter((e) => e.kind === 'run' && !e.pinned).sort((a, b) => a.created - b.created);
  const drop = new Set(runs.slice(0, Math.max(0, runs.length - KEEP_RUNS)).map((e) => e.id));
  return entries.filter((e) => !drop.has(e.id));
}

// Who writes: tools/memory.py says it's the agent; the page is him.
export const writer = (body: unknown) => ((body as {by?: unknown} | null)?.by === 'agent' ? ('agent' as const) : ('creator' as const));
