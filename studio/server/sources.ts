// Fuentes de información: what each project follows to find material for its videos (official blogs, changelogs,
// news pages, feeds…) and what an agent extracted from them. In projects/<id>/sources/: sources.json (the sources: what
// he wants in his words, links, how to read them and instructions for the agent), items.json (the results, without
// their text) and items/<id>.md (each result's text, in markdown).
//
// Extracting is always an agent's job, never this server's: from the page ("Extraer", a new general conversation he
// watches, which can use his Chrome), or from an automation's step (unattended, without it). The agent saves through
// tools/sources.py, which comes through here like the page, so the page follows. The project is passed explicitly
// when the caller may be in another one than the open project (an agent keeps working in its own after he switches).
import fs from 'node:fs';
import path from 'node:path';
import type {Source, SourceItem, SourceItemDetail, SourceItemList, SourcesView} from '../shared/types.ts';
import * as doc from '../shared/docs/sources.ts';
import {bad} from '../shared/docs/errors.ts';
import {readJson, writeJson} from './platform.ts';
import {getKey} from './settings.ts';
import {PROJECT, ROOT, listProjects, projectDir} from './workspace.ts';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const {sameUrl, linksOf} = doc;

function dirOf(project?: string) {
  const id = project || PROJECT;
  if (!listProjects().some((p) => p.id === id)) throw bad(`no existe el proyecto «${id}»`, 404);
  return path.join(projectDir(id), 'sources');
}
const sourcesFile = (dir: string) => path.join(dir, 'sources.json');
const itemsFile = (dir: string) => path.join(dir, 'items.json');
const mdFile = (dir: string, id: string) => path.join(dir, 'items', `${id}.md`);

/* ───── The files around the rules (shared/docs/sources.ts, which the account's web uses too) ───── */

const raw = (file: string) => (fs.existsSync(file) ? readJson<unknown>(file) : undefined);
const readSources = (dir: string): Source[] => doc.readSources(raw(sourcesFile(dir)), path.relative(ROOT, sourcesFile(dir)));
const readItems = (dir: string): SourceItem[] => doc.readItems(raw(itemsFile(dir)), path.relative(ROOT, itemsFile(dir)));
const readMarkdown = (dir: string, id: string) => (fs.existsSync(mdFile(dir, id)) ? fs.readFileSync(mdFile(dir, id), 'utf8') : '');
function writeMarkdown(dir: string, id: string, markdown: string) {
  fs.mkdirSync(path.dirname(mdFile(dir, id)), {recursive: true});
  fs.writeFileSync(mdFile(dir, id), markdown);
}

/* ───── The page ───── */

export function view(project?: string): SourcesView {
  const dir = dirOf(project);
  return doc.view(readSources(dir), readItems(dir));
}

export function source(project: string | undefined, ref: string) {
  return doc.find(readSources(dirOf(project)), ref);
}

function changeSources(project: string | undefined, fn: (all: Source[]) => void) {
  const dir = dirOf(project);
  const all = readSources(dir);
  fn(all);
  writeJson(sourcesFile(dir), {sources: all});
  return view(project);
}

export const addSource = (project: string | undefined, input: Record<string, unknown>) => changeSources(project, (all) => doc.addSource(all, input));
export const editSource = (project: string | undefined, ref: string, input: Record<string, unknown>) => changeSources(project, (all) => doc.editSource(all, ref, input));

// Its results go with it.
export function removeSource(project: string | undefined, ref: string) {
  const dir = dirOf(project);
  const all = readSources(dir);
  const items = readItems(dir);
  const gone = doc.removeSource(all, items, ref);
  for (const id of gone) fs.rmSync(mdFile(dir, id), {force: true});
  writeJson(itemsFile(dir), {items});
  writeJson(sourcesFile(dir), {sources: all});
  return view(project);
}

// An agent finished going through it (whether it found anything or not).
export const markRun = (project: string | undefined, ref: string, input: Record<string, unknown>) => changeSources(project, (all) => doc.markRun(all, ref, input));

/* ───── Results ───── */

export type ItemQuery = doc.ItemQuery;

// The table: filtered, ordered and paged by the rules. The search also looks in each result's text.
export function listItems(project: string | undefined, query: ItemQuery): SourceItemList {
  const dir = dirOf(project);
  return doc.listItems(readItems(dir), readSources(dir), query, (id) => readMarkdown(dir, id));
}

export function item(project: string | undefined, id: string): SourceItemDetail {
  const dir = dirOf(project);
  return {...doc.itemIn(readItems(dir), id), markdown: readMarkdown(dir, id)};
}

function changeItems<T>(project: string | undefined, fn: (items: SourceItem[], dir: string) => T): T {
  const dir = dirOf(project);
  const items = readItems(dir);
  const out = fn(items, dir);
  writeJson(itemsFile(dir), {items});
  return out;
}

// A result found by an agent; the same page again in the same source isn't saved twice (shared/docs/sources.ts).
export const addItem = (project: string | undefined, input: Record<string, unknown>) =>
  changeItems(project, (items, dir) => {
    const {result, markdown} = doc.addItem(readSources(dir), items, input);
    if (markdown !== null) writeMarkdown(dir, result.item.id, markdown);
    return result;
  });

export const editItem = (project: string | undefined, id: string, input: Record<string, unknown>) =>
  changeItems(project, (items, dir) => {
    const {item: it, markdown} = doc.editItem(items, id, input);
    if (markdown !== null) writeMarkdown(dir, it.id, markdown);
    return it;
  });

export const removeItem = (project: string | undefined, id: string) =>
  changeItems(project, (items, dir) => {
    doc.removeItem(items, id);
    fs.rmSync(mdFile(dir, id), {force: true});
    return {ok: true};
  });

/* ───── Apify, for the agent (sources.py apify) ───── */

// Runs an actor and waits for its items (up to 5 min), with the key in Ajustes; the agent never sees the key.
// Spends from his Apify balance: the agent is told to keep runs small.
export async function apify(input: Record<string, unknown>) {
  const token = getKey('APIFY_TOKEN');
  if (!token) throw bad('falta la clave de Apify: ponla en Ajustes → Extracción de datos');
  const actor = text(input.actor, 200).replace('/', '~');
  if (!/^[\w.-]+~[\w.-]+$/.test(actor)) throw bad('actor no válido: usa usuario/actor, p. ej. apify/website-content-crawler');
  const maxItems = Math.min(Math.max(Number(input.maxItems) || 20, 1), 500);
  const body = isObj(input.input) ? input.input : {};
  const r = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=300&maxItems=${maxItems}`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(320_000),
  });
  const data = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) throw bad(`Apify respondió ${r.status}: ${isObj(data) && isObj(data.error) ? String(data.error.message) : 'sin detalle'}`, 502);
  return Array.isArray(data) ? data.slice(0, maxItems) : [];
}

/* ───── For the agent ───── */

// The request "Extraer" sends to a new general conversation, and an automation's step to its agent. ids: those
// sources (none: every active one). unattended: nobody is watching, so no Chrome.
export function extractRequest(project: string | undefined, ids: string[], run: string, unattended = false) {
  const all = readSources(dirOf(project));
  // Chosen ones that were deleted since (an automation's step) are skipped.
  const chosen = ids.length ? all.filter((s) => ids.includes(s.id)) : all.filter((s) => s.enabled);
  if (!chosen.length) throw bad(ids.length ? 'esas fuentes ya no existen' : all.length ? 'no hay fuentes activas' : 'todavía no hay fuentes: crea una primero');
  const list = chosen.map((s) => `- «${s.name}» (id ${s.id}; ${s.links.length} enlaces${s.lastRun ? `; última vez ${new Date(s.lastRun.at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '; nunca extraída'})`);
  const text = chosen.length === 1 ? `Extrae lo nuevo de la fuente «${chosen[0].name}».` : `Extrae lo nuevo de estas ${chosen.length} fuentes de información.`;
  const note = [
    'Extracción de Fuentes de información. Fuentes:',
    ...list,
    `Para cada una, una a una: lee su definición completa (${run} show <id>: enlaces, método e instrucciones) y lo que ya se guardó (${run} items --source <id> --limit 40), visita sus enlaces con lo que tengas (mira abajo: Leer la web) y guarda cada cosa nueva y relevante según su descripción e instrucciones con ${run} add (título claro en el idioma del proyecto, enlace propio, fecha de publicación, resumen de 1-2 frases, 1-4 etiquetas, y el contenido en markdown con --markdown-file: lo importante, con datos, cifras y citas textuales, no solo un resumen). No dupliques: si add dice que ya existía, sigue. Al terminar cada fuente: ${run} done <id> --added N --note "…" (o --error "…" si no se pudo leer).`,
    `Leer la web: tú eliges cómo, con lo que tengas, de lo más barato a lo más caro: ${READ_WEB}${unattended ? ' Nadie está delante: no tienes su Chrome.' : ' Si tienes Claude in Chrome, sirve para lo que pide sesión iniciada: úsalo solo para leer, en una pestaña nueva.'} Si una fuente no se deja leer de ninguna forma, márcala con done --error y sigue.`,
    'Al final, un resumen breve por fuente: cuántos resultados nuevos y lo más interesante para un video.',
  ].join('\n');
  return {text, note};
}

// How the extracting agent reads the web: whatever it has, never a method fixed by him.
const READ_WEB =
  'curl o tu herramienta de fetch; el feed RSS/Atom o el sitemap si los hay; https://r.jina.ai/<url> para una página que necesita JavaScript (devuelve markdown); y para lo que no salga así, Apify con sources.py apify (gasta de su saldo).';
const INSTRUCTIONS_LINE =
  'Las instrucciones (markdown) son para el agente que la extraerá cada vez, sin contexto ni nadie a quien preguntar: qué buscar y qué ignorar, dónde mirar en cada enlace, cómo reconocer lo nuevo, qué datos guardar de cada resultado (cifras, fechas, citas), qué etiquetas usar y cómo leer cada enlace si lo comprobaste (p. ej. «tiene RSS en …», «necesita r.jina.ai»).';

// "Nueva fuente": he says in a line what he wants to extract, and the agent interviews him in a new general
// conversation, finds the links he doesn't have, and creates the source when it has all it needs.
export function createRequest(project: string | undefined, want: unknown, run: string) {
  const what = text(want, 2000);
  if (!what) throw bad('di qué información quieres extraer');
  const existing = readSources(dirOf(project)).map((s) => `«${s.name}»`);
  const note = [
    'Crear una fuente de información (página Fuentes de información) con él, en esta conversación. Él está delante: es una entrevista corta, no un formulario.',
    existing.length ? `Fuentes que ya tiene: ${existing.join(', ')}. Si lo que pide encaja en una, díselo y propón ampliarla en vez de duplicarla.` : 'Todavía no tiene fuentes.',
    '1. Pregúntale en un solo mensaje, breve, solo lo que no esté claro en lo que escribió: qué quiere sacar exactamente y para qué videos, si tiene enlaces o sitios concretos (si no, los buscas tú), qué ignorar, y lo que haga falta para entenderlo. Si ya está todo claro, no preguntes y sigue.',
    `2. Con sus respuestas, busca en internet las páginas oficiales y fiables que falten (blogs, notas de prensa, changelogs, documentación, feeds RSS/Atom) y comprueba que se pueden leer (${READ_WEB}).`,
    '3. Enséñale la propuesta: nombre corto, qué se extrae, los enlaces con una línea de por qué cada uno, y el resumen de las instrucciones. Termina preguntando si la creas así.',
    `4. Cuando diga que sí: ${run} source add "nombre" --description "lo que quiere, en sus palabras" --link "Etiqueta | https://…" (uno por enlace) --instructions-file <archivo.md>. ${INSTRUCTIONS_LINE} Luego dile que ya está en la página y pregúntale si extraes ahora (no lo hagas sin su sí).`,
  ].join('\n');
  return {text: what, note};
}

// "Completar con el agente": he described the source in words; the agent finds its links and writes its instructions.
export function configureRequest(project: string | undefined, ref: string, run: string) {
  const s = doc.find(readSources(dirOf(project)), ref);
  const text = `Configura la fuente de información «${s.name}».`;
  const note = [
    `Fuente de información a configurar (id ${s.id}). Lo que quiere de ella, en sus palabras: ${s.description || '(no lo dijo: dedúcelo del nombre)'}`,
    s.links.length ? `Enlaces que ya tiene: ${s.links.map((l) => l.url).join(', ')}` : 'Todavía no tiene enlaces.',
    s.instructions ? `Instrucciones actuales:\n${s.instructions}` : '',
    `Busca en internet las páginas oficiales y fiables de donde sacarlo (blogs, notas de prensa, changelogs, documentación, feeds RSS/Atom si los hay), comprueba que se pueden leer y cómo (${READ_WEB}), y guárdalo con ${run} source edit ${s.id} --link "Etiqueta | https://…" (uno por enlace; reemplaza los que tenga) --instructions-file <archivo.md>. ${INSTRUCTIONS_LINE} No extraigas resultados ahora salvo que te lo pida. Al final, enséñale los enlaces y un resumen de las instrucciones, y pregúntale si quiere ajustar algo o extraer ya.`,
  ]
    .filter(Boolean)
    .join('\n');
  return {text, note};
}

// "Convertir en idea": a result to the Ideas de contenido board.
export function ideaRequest(project: string | undefined, id: string, run: string) {
  const it = item(project, id);
  return {
    text: `Convierte en idea de contenido el resultado «${it.title}» de Fuentes de información.`,
    note: `Resultado ${it.id} de Fuentes de información (léelo entero con ${run} item ${it.id}). Propón 1-3 ángulos para un reel según su perfil de audiencia, y al aprobar uno, añádelo al tablero de ideas con el enlace original en las notas; luego márcalo como usado con ${run} edit ${it.id} --state used.`,
  };
}

export const agentNote = (run: string) =>
  `Fuentes de información (página del mismo nombre, encima de Inspiración; por proyecto): las fuentes que sigue para encontrar material (blogs oficiales, changelogs, noticias, feeds…), cada una con lo que quiere en sus palabras, enlaces e instrucciones para el agente que la extrae (cómo leerla lo decides tú, con lo que tengas), y debajo una tabla con lo extraído (título, enlace, fecha, resumen, etiquetas, estado new/read/used/discarded y el contenido en markdown). Todo con ${run} (nunca editando projects/<id>/sources/ a mano: la página no se enteraría): show [fuente] [--json] · source add "nombre" [--description "…"] [--link "Etiqueta | URL"]… [--instructions-file f] · source edit F [--name] [--description] [--link …] (reemplaza los enlaces) [--instructions-file f] [--enable|--disable] · source rm F (borra también sus resultados: solo si te lo pidió) · items [--source F] [--state s] [--q "…"] [--since-days N] [--limit N] [--json] · item <id> (con su markdown) · add --source F --title "…" --url URL [--published AAAA-MM-DD] [--summary "…"] [--tag t]… [--link URL]… [--markdown-file f] [--update] · edit <id> [--state s] [--title] [--summary] [--tag]… [--markdown-file f] · rm <id> · done F [--added N] [--note "…"|--error "…"] · apify <usuario/actor> --input '{…}' [--max-items N] [--out f.json] (con su clave de Apify, sin que la veas; gasta de su saldo: usa pocos ítems; p. ej. apify/website-content-crawler con {"startUrls":[{"url":"…"}],"maxCrawlPages":10} devuelve markdown). Para leer la web: ${READ_WEB} Si te pide crear una fuente, entrevístale corto (qué quiere y para qué, sus enlaces si los tiene), busca tú los que falten, enséñale la propuesta y créala con source add cuando diga que sí. Fuentes por nombre o id. Cuando busque ideas o temas de actualidad, mira primero aquí (items --state pending).`;
