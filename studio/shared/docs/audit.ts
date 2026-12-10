// Auditoría (a project's fact-audit.json) as rules on the document alone: reading it, the page's view of it, his
// settings, a report's state and removing one. Running the reviewers is the app's (server/fact-audit.ts), on his
// computer; the account's web reads and changes the synced document with these same rules (it copies shared/docs/ as
// it is) and asks his computer to run or stop an audit.
import type {CarouselSlideEntry, FactAuditSettings, FactAuditVideo, FactAuditView, FactReport, FactReportState, PublicationKind} from '../types.ts';
import {bad} from './errors.ts';

export const AUDIT_PATH = 'fact-audit.json';
export const DEFAULTS: FactAuditSettings = {auto: false, prompt: '', model: '', effort: 'high'};
export const KEEP = 300;
export const MAX_PROMPT = 8000;
export const STATES: FactReportState[] = ['open', 'resolved', 'archived'];
export const SLUG = /^[a-z0-9][a-z0-9-]{0,60}$/;

export type Store = {settings: FactAuditSettings; reports: FactReport[]; seen: Record<string, string>};
// A model the reviewers can run on, with its reasoning efforts.
export type Model = {id: string; label: string; efforts: string[]};

const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

// raw: the parsed document (undefined: there's none yet; null: it can't be parsed). One that's there but isn't an object
// stops here, so a change doesn't write empty settings and no reports over it.
export function readStore(raw: unknown): Store {
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) throw bad(`no se puede leer ${AUDIT_PATH}: arréglalo o bórralo`, 500);
  const s = (raw ?? {}) as Partial<Store>;
  return {settings: {...DEFAULTS, ...obj(s.settings)} as FactAuditSettings, reports: Array.isArray(s.reports) ? s.reports : [], seen: s.seen && typeof s.seen === 'object' ? s.seen : {}};
}
// The document as written back: the newest KEEP reports.
export const toDoc = (s: Store): Store => ({...s, reports: s.reports.slice(-KEEP)});

/* ───── What's checked ───── */

const clean = (s: unknown, max: number) => (typeof s === 'string' ? s.slice(0, max) : '');
export const SLIDE_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
// A carousel's slides as carousel.json has them, made safe to use: unknown fields dropped, bad or repeated ids left out.
export function slidesOf(raw: unknown): CarouselSlideEntry[] {
  const list = obj(raw).slides;
  const seen = new Set<string>();
  return (Array.isArray(list) ? list : []).flatMap((x): CarouselSlideEntry[] => {
    const o = obj(x);
    const id = typeof o.id === 'string' ? o.id : '';
    if (!SLIDE_ID.test(id) || seen.has(id)) return [];
    seen.add(id);
    const notes = clean(o.notes, 2000);
    return [{id, title: clean(o.title, 200), text: clean(o.text, 4000), ...(notes ? {notes} : {})}];
  });
}
// A carousel's text as the reviewers read it: one line per slide with its number and id, so each finding can say
// which slide it's on.
export function scriptOf(slides: CarouselSlideEntry[]) {
  const line = (t: string) => t.replace(/\s+/g, ' ').trim();
  return slides.flatMap((s, i) => (s.text.trim() ? [`Lámina ${i + 1} (${s.id}${line(s.title) ? `, «${line(s.title)}»` : ''}): ${line(s.text)}`] : [])).join('\n');
}
// What counts as a change is the words: this is what's hashed (sha1) for scriptHash and seen. A carousel's slide
// numbers, ids and titles are left out, so reordering or renaming slides doesn't call for a new audit.
export const hashable = (script: string) =>
  script
    .split('\n')
    .map((l) => l.replace(/^L[áa]mina \d+ \([a-z0-9-]+(?:, «.*?»)?\): /, ''))
    .join('\n');

/* ───── The page ───── */

// The model chosen, if the agent still offers it ('' otherwise: the smart tier), and its effort if that model has it
// ('' otherwise: the CLI's own).
export const modelFor = (s: FactAuditSettings, models: Model[]) => (s.model && models.some((m) => m.id === s.model) ? s.model : '');
export function effortFor(s: FactAuditSettings, models: Model[]) {
  const efforts = models.find((m) => m.id === modelFor(s, models))?.efforts ?? [];
  return efforts.includes(s.effort) ? s.effort : efforts.includes(DEFAULTS.effort) ? DEFAULTS.effort : '';
}

// A video as the page lists it: script, its text now ('' none); placeholder: still its template's.
export type VideoInfo = {slug: string; kind?: PublicationKind; title: string; script: string; placeholder: boolean; updated: number};

// busy: whether a report is waiting or being run now (one that says so but isn't was cut). hash: sha1 of hashable().
export function view(s: Store, videos: VideoInfo[], busy: (id: string) => boolean, hash: (script: string) => string, agent: string, models: Model[], waiting: ReadonlySet<string> = new Set()): FactAuditView {
  const scripts = new Map(videos.map((v) => [v.slug, v.script]));
  const reports = s.reports
    .map((r) => {
      const cut = (r.status === 'running' || r.status === 'queued') && !busy(r.id);
      const script = scripts.get(r.slug);
      return {...r, status: cut ? ('interrupted' as const) : r.status, stale: script !== undefined && !!script && hash(script) !== r.scriptHash};
    })
    .reverse();
  const list: FactAuditVideo[] = videos.map((v) => {
    const last = reports.find((r) => r.slug === v.slug && r.status === 'done');
    return {
      slug: v.slug,
      ...(v.kind === 'carousel' ? {kind: 'carousel' as const} : {}),
      title: v.title || v.slug,
      script: !!v.script && !v.placeholder,
      updated: Math.round(v.updated),
      lastAudit: last?.finished ?? null,
      stale: !!last && hash(v.script) !== last.scriptHash,
      busy: waiting.has(v.slug) || reports.some((r) => r.slug === v.slug && (r.status === 'queued' || r.status === 'running')),
    };
  });
  list.sort((a, b) => b.updated - a.updated);
  return {settings: {...s.settings, model: modelFor(s.settings, models), effort: effortFor(s.settings, models)}, agent, models, videos: list, reports};
}

// His instructions, the model and its effort, and the automatic audit. Turning it on counts the scripts there are now as
// seen (only those saved from then on get a report): scripts gives them, hashed.
export function setSettings(s: Store, input: unknown, agent: string, models: Model[], scripts: () => Record<string, string>) {
  const i = obj(input);
  if (typeof i.prompt === 'string') {
    if (i.prompt.length > MAX_PROMPT) throw bad(`las instrucciones caben en ${MAX_PROMPT} caracteres`);
    s.settings.prompt = i.prompt.trim();
  }
  if (typeof i.model === 'string') {
    if (!models.some((m) => m.id === i.model)) throw bad(`${agent} no tiene ese modelo`);
    s.settings.model = i.model;
  }
  if (typeof i.effort === 'string') {
    const efforts = models.find((m) => m.id === modelFor(s.settings, models))?.efforts ?? [];
    if (!efforts.includes(i.effort)) throw bad('ese modelo no tiene ese nivel de esfuerzo');
    s.settings.effort = i.effort;
  }
  if (typeof i.auto === 'boolean' && i.auto !== s.settings.auto) {
    s.settings.auto = i.auto;
    if (i.auto) Object.assign(s.seen, scripts());
  }
}

export function setState(s: Store, id: string, state: unknown) {
  if (!STATES.includes(state as FactReportState)) throw bad('ese estado no existe');
  const r = s.reports.find((x) => x.id === id);
  if (!r) throw bad('ese reporte no existe', 404);
  r.state = state as FactReportState;
}

export function remove(s: Store, id: string, busy: boolean) {
  if (busy) throw bad('está en marcha: detenla antes de borrarla', 409);
  const n = s.reports.length;
  s.reports = s.reports.filter((r) => r.id !== id);
  if (s.reports.length === n) throw bad('ese reporte no existe', 404);
}

// The model list as the agent offers it: Claude's default says which model it is.
export function modelOptions(agentId: string, models: Model[]): Model[] {
  const sonnet = agentId === 'claude' ? models.find((m) => m.id === 'sonnet') : undefined;
  return models.map((m) => ({id: m.id, label: m.id === '' && sonnet ? `Predeterminado (${sonnet.label})` : m.label, efforts: m.efforts ?? []}));
}
