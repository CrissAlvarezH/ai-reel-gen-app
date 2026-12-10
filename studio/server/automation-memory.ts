// Memoria de las automatizaciones: what each automation's agents keep from one run to the next, one entry per thing
// (shared/types.ts: notes, pending, done, the runs' summaries). The source of truth is
// projects/<id>/automation-memory/<automation>.json, written only here: the page through the API, the agents through
// tools/memory.py, with the rules of shared/docs/memory.ts (the account's web uses the same ones on the synced file).
// The studio's index (db.ts) has them in automation_memory, for search and for the agent's queries.
//
// An agent doesn't get the whole memory: brief() is what it starts with (the notes, what's pending, what's pinned and
// the last runs). What's done it looks up (check, search) before doing something that could be a repeat, so that
// history can grow without costing anything until it's needed.
import fs from 'node:fs';
import path from 'node:path';
import * as rules from '../shared/docs/memory.ts';
import {MEMORY_KINDS, type AutomationMemory, type MemoryEntry, type MemoryInput, type MemoryKind} from '../shared/types.ts';
import {register, open as openIndex, sync as syncIndex, mtime, norm, row, words, type DB} from './db.ts';
import {readJson, writeJson} from './platform.ts';
import {httpError} from './reels.ts';
import {listProjects, projectDir, rel} from './workspace.ts';

export const {MAX_TEXT, MAX_ENTRIES} = rules;
const LAST_RUNS = 3; // in the brief
const BRIEF_LIMIT = 15_000;
const DIR = 'automation-memory';

export const fileOf = (project: string, automation: string) => path.join(projectDir(project), DIR, `${automation}.json`);

// strict, before a change: a file that's there but can't be read stops it, so its entries aren't written over.
function load(project: string, automation: string, strict = false): MemoryEntry[] {
  const file = fileOf(project, automation);
  const raw = fs.existsSync(file) ? (readJson<unknown>(file) ?? null) : undefined;
  return rules.readEntries(raw, strict, rel(file));
}

function save(project: string, automation: string, entries: MemoryEntry[]) {
  const file = fileOf(project, automation);
  if (entries.length) writeJson(file, {entries});
  else fs.rmSync(file, {force: true});
  reindex(project, automation);
}

/* ───── The index ───── */

const SCHEMA = `
CREATE TABLE automation_memory ( -- Automatizaciones → Memoria: what each automation's agents keep between runs (projects/<project>/automation-memory/<automation>.json)
  project    TEXT NOT NULL,    -- projects.id
  automation TEXT NOT NULL,    -- the automation's id (in projects/<project>/automations.json)
  id         TEXT NOT NULL,
  kind       TEXT NOT NULL,    -- note (a rule or lesson for every run) · pending (where to pick up) · done (already done, not to repeat) · run (the studio's summary of a run)
  text       TEXT NOT NULL,
  key        TEXT,             -- done: what it is (a slug, a topic, a URL), one entry per key
  pinned     INTEGER NOT NULL, -- 1: the agents always see it
  by         TEXT NOT NULL,    -- who wrote it last: agent · creator · studio
  run        TEXT,             -- the run it was written in
  created    INTEGER NOT NULL, -- ms since epoch
  updated    INTEGER NOT NULL,
  closed     INTEGER,          -- pending: when it was resolved, ms (null: still open)
  search     TEXT NOT NULL,    -- internal: key and text, lowercase and without accents, for LIKE
  PRIMARY KEY (project, automation, id)
);
CREATE INDEX automation_memory_of ON automation_memory (project, automation, kind, updated);
`;

// "project/automation" → its file's time when it was indexed, in this database.
const indexed = new Map<string, number>();
let indexedIn: DB | null = null;

function indexFile(d: DB, project: string, automation: string) {
  d.prepare('DELETE FROM automation_memory WHERE project = ? AND automation = ?').run(project, automation);
  const add = d.prepare('INSERT INTO automation_memory (project, automation, id, kind, text, key, pinned, by, run, created, updated, closed, search) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const e of load(project, automation))
    add.run(...row([project, automation, e.id, e.kind, e.text, e.key, e.pinned ? 1 : 0, e.by, e.run, e.created, e.updated, e.closed, norm([e.key, e.text].filter(Boolean).join('\n'))]));
  const t = mtime(fileOf(project, automation));
  if (t) indexed.set(`${project}/${automation}`, t);
  else indexed.delete(`${project}/${automation}`);
}

function files(dir: string) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.'));
  } catch {
    return [];
  }
}

function sync(d: DB) {
  if (indexedIn !== d) {
    indexed.clear();
    indexedIn = d;
    d.exec('DELETE FROM automation_memory');
  }
  const seen = new Set<string>();
  for (const {id: project} of listProjects())
    for (const f of files(path.join(projectDir(project), DIR))) {
      const automation = f.slice(0, -'.json'.length);
      seen.add(`${project}/${automation}`);
      if (indexed.get(`${project}/${automation}`) !== mtime(fileOf(project, automation))) indexFile(d, project, automation);
    }
  for (const k of [...indexed.keys()].filter((k) => !seen.has(k))) {
    const [project, automation] = k.split('/');
    indexFile(d, project, automation);
  }
}
register({name: 'automation-memory', schema: SCHEMA, sync});

// After a write: only that file, unless the index hasn't been read yet.
function reindex(project: string, automation: string) {
  try {
    const d = openIndex();
    if (indexedIn !== d) return syncIndex(true);
    d.exec('BEGIN');
    try {
      indexFile(d, project, automation);
      d.exec('COMMIT');
    } catch (e) {
      d.exec('ROLLBACK');
      throw e;
    }
  } catch (e) {
    console.error('[memoria] el índice no se pudo actualizar:', e);
  }
}

/* ───── Reading ───── */

const newest = (a: MemoryEntry, b: MemoryEntry) => b.updated - a.updated;
export const view = (project: string, automation: string): AutomationMemory => rules.view(load(project, automation));

export type SearchQuery = {q?: string; kind?: string; limit?: number};
export function search(project: string, automation: string, {q, kind, limit = 30}: SearchQuery): MemoryEntry[] {
  if (kind && !MEMORY_KINDS.includes(kind as MemoryKind)) throw httpError(400, `el tipo es uno de: ${MEMORY_KINDS.join(', ')}`);
  syncIndex();
  const where = ['project = ?', 'automation = ?'];
  const args: (string | number)[] = [project, automation];
  if (kind) where.push('kind = ?'), args.push(kind);
  for (const w of words(q)) where.push("search LIKE ? ESCAPE '\\'"), args.push(w);
  const n = Math.min(Math.max(1, Math.floor(limit) || 30), 200);
  const rows = openIndex()
    .prepare(`SELECT id, kind, text, key, pinned, by, run, created, updated, closed FROM automation_memory WHERE ${where.join(' AND ')} ORDER BY updated DESC LIMIT ${n}`)
    .all(...args) as Record<string, unknown>[];
  return rows.map((r) => {
    const e: MemoryEntry = {id: String(r.id), kind: r.kind as MemoryKind, text: String(r.text), by: r.by as MemoryEntry['by'], created: Number(r.created), updated: Number(r.updated)};
    if (r.key !== null) e.key = String(r.key);
    if (r.pinned) e.pinned = true;
    if (r.run !== null) e.run = String(r.run);
    if (r.closed !== null) e.closed = Number(r.closed);
    return e;
  });
}

// Whether something is already done: the done entry with that key (case and accents aside), or null.
export const check = (project: string, automation: string, key: string) => rules.check(load(project, automation), key);

const fmtDay = (ms: number) => new Date(ms).toLocaleDateString('es', {day: 'numeric', month: 'short', year: 'numeric'});
const fmtWhen = (ms: number) => new Date(ms).toLocaleString('es', {day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'});
const indent = (s: string) => s.replace(/\n/g, '\n  ');

// What an agent starts with, and what tools/memory.py show prints: everything but the history of what's done.
export function brief(project: string, automation: string, tool = 'memory.py') {
  const all = load(project, automation).reverse(); // the last written first, for ties
  if (!all.length) return 'La memoria está vacía: es la primera ejecución o nadie anotó nada todavía.';
  const notes = all.filter((e) => e.kind === 'note').sort((a, b) => Number(b.by === 'creator') - Number(a.by === 'creator') || newest(a, b));
  const pending = all.filter((e) => e.kind === 'pending' && !e.closed).reverse().sort((a, b) => a.created - b.created);
  const pinned = all.filter((e) => (e.kind === 'done' || e.kind === 'run') && e.pinned).sort(newest);
  const runs = all.filter((e) => e.kind === 'run' && !e.pinned).sort((a, b) => b.created - a.created).slice(0, LAST_RUNS);
  const done = all.filter((e) => e.kind === 'done');
  const out: string[] = [];
  let size = 0;
  const section = (title: string, items: MemoryEntry[], line: (e: MemoryEntry) => string, more: string) => {
    if (!items.length) return;
    out.push(`## ${title} (${items.length})`);
    for (const [i, e] of items.entries()) {
      const l = line(e);
      if (size + l.length > BRIEF_LIMIT) {
        out.push(`- … y ${items.length - i} más: ${more}`);
        break;
      }
      out.push(l);
      size += l.length;
    }
    out.push('');
  };
  section('Notas', notes, (e) => `- [${e.id}]${e.by === 'creator' ? ' (del creador)' : ''} ${indent(e.text)}`, `${tool} search --kind note`);
  section('Pendientes', pending, (e) => `- [${e.id}] (desde el ${fmtDay(e.created)}) ${indent(e.text)}`, `${tool} search --kind pending`);
  section('Fijados', pinned, (e) => `- [${e.id}] ${e.kind === 'run' ? `ejecución del ${fmtWhen(e.created)}: ` : e.key ? `${e.key}: ` : ''}${indent(e.text)}`, `${tool} search`);
  section('Últimas ejecuciones', runs, (e) => `- ${fmtWhen(e.created)}: ${indent(e.text)}`, `${tool} search --kind run`);
  const pinnedDone = pinned.filter((e) => e.kind === 'done').length;
  out.push(
    done.length
      ? `Hechos registrados: ${done.length}${pinnedDone ? ` (${pinnedDone} fijados arriba)` : ''}, el último el ${fmtDay(Math.max(...done.map((e) => e.updated)))}. No van aquí: antes de hacer algo que podría estar repetido, compruébalo con ${tool} check <clave> o ${tool} search <palabras>.`
      : 'Hechos registrados: ninguno todavía.',
  );
  return out.join('\n');
}

/* ───── Writing ───── */

// A done entry whose key is already there updates that one: one entry per key.
export function add(project: string, automation: string, input: MemoryInput, by: MemoryEntry['by'], run?: string): {entry: MemoryEntry; existed: boolean} {
  const {entries, entry, existed} = rules.add(load(project, automation, true), input, by, run);
  save(project, automation, entries);
  return {entry, existed};
}

export function edit(project: string, automation: string, id: string, input: MemoryInput, by: MemoryEntry['by']): MemoryEntry {
  const {entries, entry} = rules.edit(load(project, automation, true), id, input, by);
  save(project, automation, entries);
  return entry;
}

export const remove = (project: string, automation: string, id: string) => save(project, automation, rules.remove(load(project, automation, true), id));

export const clear = (project: string, automation: string) => save(project, automation, []);

// The studio's summary of a run, when it ends. The oldest unpinned ones go past KEEP_RUNS.
export const logRun = (project: string, automation: string, run: string, summary: string) => save(project, automation, rules.logRun(load(project, automation, true), run, summary));
