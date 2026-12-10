// Automatizaciones (a project's automations.json) as rules on the document alone: what a flow may be and how the page
// adds, edits and removes one. The app's server/automations.ts reads and writes the file around them (and runs the
// flows); the account's web does the same on the synced document (it copies shared/docs/ as it is). The synced document
// has no runs: those stay on the computer that ran them.
import crypto from 'node:crypto';
import {nextRun, validZone} from '../cron.ts';
import {ALL_EXTERNAL, MAX_ACCOUNT_REELS, type Automation, type AutomationInput, type AutomationRun, type AutomationStep} from '../types.ts';
import {bad} from './errors.ts';

export const AUTOMATIONS_PATH = 'automations.json';
export const MAX_PROMPT = 20_000;

export type Store = {automations: Automation[]; runs: AutomationRun[]};

// The agent CLIs a step may choose, with their models and efforts (the app's AGENTS; on the web, what his motor reported).
export type AgentChoices = {id: string; label: string; models: {id: string; efforts: string[]}[]}[];
// What a step is checked against, from wherever the rules run.
export type StepContext = {
  agents: AgentChoices | null; // null: not known there; a well-formed choice is kept as it is
  sources: ReadonlySet<string>; // the project's sources' ids
  isFollowed: (username: unknown) => boolean; // scanned in Inspiración
  ownReel: (code: unknown) => {code: string; label: string}; // one of Mi cuenta's reels (throws when it isn't)
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const newId = () => crypto.randomBytes(4).toString('hex');

// A file that's there but can't be read (edited by hand, cut) stops here, so the next change doesn't write an empty list
// over his automations and their history. whereFrom: how to name it in the error.
export function readStore(raw: unknown, whereFrom = AUTOMATIONS_PATH): Store {
  if (raw === undefined) return {automations: [], runs: []};
  if (!isObj(raw) || (raw.automations !== undefined && !Array.isArray(raw.automations)) || (raw.runs !== undefined && !Array.isArray(raw.runs)))
    throw bad(`no se puede leer ${whereFrom}: arréglalo o bórralo`, 500);
  return {automations: [], runs: [], ...(raw as Partial<Store>)};
}

// An agent step's own CLI, model and effort: ones that CLI offers ('' = its default). None: the one in Ajustes.
function agentChoice(st: Record<string, unknown>, agents: AgentChoices | null): {agent?: string; model?: string; effort?: string} {
  if (st.agent === undefined || st.agent === null) return {};
  const model = typeof st.model === 'string' ? st.model : '';
  const effort = typeof st.effort === 'string' ? st.effort : '';
  if (!agents) {
    if (typeof st.agent !== 'string' || !/^[a-z0-9-]{1,40}$/.test(st.agent) || model.length > 120 || !/^[a-z]{0,20}$/.test(effort)) throw bad('ese agente no es válido');
    return {agent: st.agent, model, effort};
  }
  const cli = agents.find((x) => x.id === st.agent);
  if (!cli) throw bad('ese agente no existe');
  const m = cli.models.find((x) => x.id === model);
  if (!m && !(model === '' && !cli.models.length)) throw bad(`${cli.label} no tiene el modelo «${model}»`);
  if (effort && !m?.efforts.includes(effort)) throw bad(`ese modelo de ${cli.label} no tiene el esfuerzo «${effort}»`);
  return {agent: cli.id, model, effort};
}

// prior: the steps it had. A reel, source or account it already points to stays valid even if it's gone, or a broken
// flow couldn't be turned off: the run says so.
export function cleanStep(raw: unknown, prior: AutomationStep[], ctx: StepContext): AutomationStep {
  const st = isObj(raw) ? raw : {};
  if (st.type === 'post') return prior.find((p) => p.type === 'post' && p.code === st.code) ?? {type: 'post', ...ctx.ownReel(st.code)};
  if (st.type === 'agent') {
    const prompt = typeof st.prompt === 'string' ? st.prompt.trim() : '';
    if (!prompt || prompt.length > MAX_PROMPT) throw bad(`cada paso de agente necesita un prompt de hasta ${MAX_PROMPT} caracteres`);
    return {type: 'agent', prompt, ...agentChoice(st, ctx.agents)};
  }
  if (st.type === 'sources') {
    const had = new Set(prior.flatMap((p) => (p.type === 'sources' ? p.sources : [])));
    const ids = Array.isArray(st.sources) ? [...new Set(st.sources.filter((x): x is string => typeof x === 'string'))] : [];
    if (ids.some((id) => !had.has(id) && !ctx.sources.has(id))) throw bad('esa fuente ya no existe: elígela otra vez');
    return {type: 'sources', sources: ids, ...agentChoice(st, ctx.agents)};
  }
  if (st.type === 'account') {
    const limit = Number(st.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ACCOUNT_REELS) throw bad(`el paso de Mi cuenta descarga de 1 a ${MAX_ACCOUNT_REELS} reels`);
    return {type: 'account', limit};
  }
  if (st.type === 'external') {
    const limit = Number(st.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ACCOUNT_REELS) throw bad(`el paso de cuenta externa descarga de 1 a ${MAX_ACCOUNT_REELS} reels`);
    if (st.username === ALL_EXTERNAL) return {type: 'external', username: ALL_EXTERNAL, limit};
    if (!prior.some((p) => p.type === 'external' && p.username === st.username) && !ctx.isFollowed(st.username)) throw bad('elige una cuenta escaneada en Inspiración');
    return {type: 'external', username: st.username as string, limit};
  }
  throw bad('ese tipo de paso no existe');
}

// Which steps need the context's slower parts, so a caller can skip reading what nobody asks for.
export const needs = (input: unknown) => {
  const steps = isObj(input) && Array.isArray(input.steps) ? input.steps.filter(isObj) : [];
  const has = (t: string) => steps.some((s) => s.type === t);
  return {sources: has('sources'), external: has('external'), post: has('post'), agents: has('agent') || has('sources')};
};

// tz: the zone of the page that saves it (its cron is in that zone's time); none keeps the one it had (priorTz).
export function clean(input: unknown, prior: AutomationStep[], ctx: StepContext, priorTz?: string): AutomationInput {
  const i = isObj(input) ? input : {};
  const name = typeof i.name === 'string' ? i.name.trim() : '';
  if (!name || name.length > 80) throw bad('ponle un nombre de hasta 80 caracteres');
  const cron = typeof i.cron === 'string' ? i.cron.trim().replace(/\s+/g, ' ') : '';
  if (i.tz !== undefined && i.tz !== null && i.tz !== '' && !validZone(i.tz)) throw bad('esa zona horaria no existe');
  const tz = validZone(i.tz) ? i.tz : priorTz;
  if (!nextRun(cron, new Date(), tz)) throw bad('esa expresión cron no es válida o nunca ocurre');
  if (!Array.isArray(i.steps) || !i.steps.length) throw bad('añade al menos un paso');
  return {name, cron, ...(tz ? {tz} : {}), enabled: i.enabled !== false, steps: i.steps.map((st) => cleanStep(st, prior, ctx))};
}

export const find = (s: Store, id: string) => {
  const a = s.automations.find((x) => x.id === id);
  if (!a) throw bad('esa automatización no existe', 404);
  return a;
};

/* ───── Changes (each one on the store as it is now) ───── */

export function add(s: Store, input: unknown, ctx: StepContext, now = Date.now()) {
  const a: Automation = {id: newId(), created: now, ...clean(input, [], ctx)};
  s.automations.push(a);
  return a;
}

// A run going on keeps the steps it started with.
export function edit(s: Store, id: string, input: unknown, ctx: StepContext) {
  const a = find(s, id);
  Object.assign(a, clean(input, a.steps, ctx, a.tz));
  return a;
}

export function remove(s: Store, id: string) {
  find(s, id);
  s.automations = s.automations.filter((a) => a.id !== id);
}
