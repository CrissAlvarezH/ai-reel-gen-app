// A new reel starts like a new chat: its author writes the first message, a quick one-off agent call
// names the video (title + slug), the folder is copied from its style's template and the reel's own agent gets
// that message. npm install runs in the background so the conversation doesn't wait for it.
import {ROOT, httpError, listSlugs, title as videoTitle, validSlug} from './reels.ts';
import {findStyle, newVideoStyle} from './styles.ts';
import {findFormat} from './formats.ts';
import * as footage from './footage.ts';
import {agentCli} from './agent.ts';
import {getProfile, newVideoFormat} from './config.ts';
import {PROJECT_DIR, VIDEOS, seedMissing, withProject} from './workspace.ts';
import {npm} from './platform.ts';
import {isolating, spawnIsolated} from './isolation.ts';
import {resolveFormat, scaffold, scaffoldCarousel} from './scaffold.ts';
import {carouselStyle, newCarouselStyle} from './styles.ts';
import * as carousel from './carousel.ts';
import fs from 'node:fs';
import path from 'node:path';
import type {UiContext} from '../shared/types.ts';

const NAMER = (lang: string, what = 'un video explicativo nuevo (vertical') => [
  `Le pones nombre a ${what}, en ${lang}) a partir del primer mensaje de su autor.`,
  'Responde SOLO con JSON, sin texto alrededor: {"title": "...", "slug": "..."}.',
  `title: corto (2 a 6 palabras), en ${lang}, con mayúscula solo al inicio, sin comillas ni punto final; nombra el tema, no el gancho.`,
  'slug: 2 a 4 palabras clave del tema en minúsculas separadas por guiones, sin tildes ni ñ (p. ej. jwt-datos-sensibles).',
].join('\n');

const slugify = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

async function askName(text: string, language: string, what?: string): Promise<{title: string; slug: string} | null> {
  try {
    const reply = await agentCli.ask(text.slice(0, 4000), NAMER(language, what));
    const j = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '') as {title?: unknown; slug?: unknown};
    return {title: String(j.title ?? '').trim().slice(0, 80), slug: slugify(String(j.slug ?? j.title ?? ''))};
  } catch {
    return null; // fall back to the message's first words
  }
}

function unique(base: string) {
  const taken = new Set(listSlugs());
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

// Videos whose npm install is still running: deleting one now would leave npm writing into its folder.
const installs = carousel.installs;
export const installing = (slug: string) => installs.has(slug);

function install(slug: string, dir: string, onInstalled?: (slug: string, ok: boolean, log: string) => void) {
  installs.add(slug);
  // Isolated, in a container: what it installs has to run there (Linux), and a package's install scripts are code too.
  const p = isolating() ? spawnIsolated('render', 'npm', ['install', '--silent'], {cwd: dir}) : npm(['install', '--silent'], {cwd: dir});
  let log = '';
  p.stderr?.on('data', (d: Buffer) => (log = (log + d).slice(-2000)));
  let ended = false;
  const done = (ok: boolean) => {
    if (ended) return;
    ended = true;
    installs.delete(slug);
    onInstalled?.(slug, ok, log);
  };
  p.on('error', () => done(false));
  p.on('close', (code) => done(code === 0));
}

// project: the one it's made in (a job of the motor names its own; none: the open one). What reads or writes the
// project runs there, before and after asking the agent for its name.
const inProject = <T>(project: string | undefined, fn: () => T) => (project ? withProject(project, fn) : fn());

// A new carousel: named like a video from its first message, copied from carousel-template/ in the style chosen (one
// that does carousels; none: the project's, else the first), optionally from a video of the project (its script is
// the agent's input; the carousel keeps its own conversation and files).
export async function createCarousel(text: unknown, styleId: unknown, fromVideo: unknown, onInstalled?: (slug: string, ok: boolean, log: string) => void, project?: string) {
  if (typeof text !== 'string' || !text.trim()) throw httpError(400, 'escribe de qué va el carrusel');
  const {style, from, language} = inProject(project, () => {
    const style = styleId == null ? newCarouselStyle() : carouselStyle(styleId);
    if (!style) throw httpError(400, styleId == null ? 'ningún estilo hace carruseles todavía' : 'ese estilo no hace carruseles');
    const from = fromVideo == null || fromVideo === '' ? undefined : fromVideo;
    if (from !== undefined && !(validSlug(from) && listSlugs().includes(from) && carousel.kindIn(path.join(VIDEOS, from)) === 'video')) throw httpError(400, 'ese video no existe en este proyecto');
    // A workspace from before carousels gets the template and the skill (only what's missing; nothing is replaced).
    seedMissing(['carousel-template', '.claude/skills/carousel']);
    return {style, from: from as string | undefined, language: getProfile().language};
  });
  const named = await askName(text.trim(), language, 'un carrusel de Instagram nuevo (láminas de 4:5');
  const fallback = text.trim().split(/\s+/).slice(0, 6).join(' ');
  const title = named?.title || fallback.slice(0, 60);
  const {slug, dir} = inProject(project, () => {
    const slug = unique((named && validSlug(named.slug) && named.slug) || slugify(fallback) || 'carrusel');
    return {slug, dir: scaffoldCarousel({root: ROOT, project: PROJECT_DIR, slug, style: style.id, title, from})};
  });
  if (!fs.existsSync(path.join(dir, carousel.MANIFEST))) throw httpError(500, 'no se pudo copiar la plantilla del carrusel');
  install(slug, dir, onInstalled);
  return {slug, title, style, from: from ?? null};
}

// formatId: the kind of video (formats/<id>; null: the default). clips: his recording, staged by Nuevo reel
// (footage.ts), for formats that need it.
export async function create(text: unknown, styleId: unknown, formatId: unknown, clips: unknown, onInstalled?: (slug: string, ok: boolean, log: string) => void, project?: string) {
  if (typeof text !== 'string' || !text.trim()) throw httpError(400, 'escribe de qué va el video');
  const {style, kind, language} = inProject(project, () => {
    const style = styleId == null ? newVideoStyle() : findStyle(styleId);
    if (!style) throw httpError(400, 'ese estilo no existe');
    const kind = findFormat(formatId);
    if (kind === undefined) throw httpError(400, 'ese formato no existe');
    if (kind?.footage && !(Array.isArray(clips) && clips.length)) throw httpError(400, `el formato «${kind.name}» necesita tu ${kind.voiceOnly ? 'audio' : 'video'}: súbelo antes de crear el reel`);
    return {style, kind, language: getProfile().language};
  });
  const named = await askName(text.trim(), language);
  const fallback = text.trim().split(/\s+/).slice(0, 6).join(' ');
  const title = named?.title || fallback.slice(0, 60);

  const {slug, dir, uploaded} = inProject(project, () => {
    const slug = unique((named && validSlug(named.slug) && named.slug) || slugify(fallback) || 'reel');
    // The same routine as scripts/new-video.sh (scripts/new-video.mjs).
    const dir = scaffold({root: ROOT, project: PROJECT_DIR, slug, style: style.id, template: style.template, kind: resolveFormat(ROOT, kind?.id), title, format: newVideoFormat()});
    return {slug, dir, uploaded: kind?.footage ? footage.adopt(slug, clips) : []};
  });

  install(slug, dir, onInstalled);
  return {slug, title, style, kind, uploaded};
}

/* ───── Its first turn ───── */

// Its first turn only gives its read of the idea and asks whether to start (FIRST_TURN).
const FIRST_TURN =
  'Antes de nada: en este primer turno NO investigues, no busques en internet, no leas skills ni archivos, no transcribas nada, no escribas ni cambies archivos y no uses ninguna herramienta. ' +
  'Responde solo con un párrafo breve, de tres o cuatro frases, con tu análisis de la idea (qué promete, a quién le sirve, qué ángulo ves y qué le falta) y termina con esta pregunta, tal cual y en su propia línea: ¿Empiezo la investigación para la creación? ' +
  'Cuando responda que sí, arranca el proceso completo (skill reel-studio). Si te corrige o añade algo, ajusta el párrafo y vuelve a preguntar: no empieces hasta su sí.';
// Started from a card (Usar una idea guardada, Idear para tu audiencia): no idea yet, so the first turn proposes three.
const FIRST_PICK =
  'Antes de nada: en este primer turno solo puedes leer, sin cambiar nada: el tablero de ideas (tools/ideas.py show), el perfil de audiencia (config/audience.json) y los títulos de los videos que ya hizo (videos/*/title.txt). No busques en internet, no escribas ni cambies archivos. ' +
  'Responde con una o dos frases de análisis y luego 3 propuestas numeradas, la que recomiendas primero. Cada una: un título corto en negrita, de qué va el video en una frase, a quién le pega (el problema o deseo de su perfil y el nivel de conciencia al que le habla) y el gancho de apertura entre comillas. ' +
  'Termina con esta pregunta, tal cual y en su propia línea: ¿Con cuál empezamos? ' +
  'Cuando elija una (o la corrija o combine), actualiza title.txt con ese tema y arranca el proceso completo (skill reel-studio): investigación, guion y video. Si ninguna le convence, propone otras 3 distintas y vuelve a preguntar.';
// A new carousel: the same start as a video, its own first turn.
const CAROUSEL_FIRST_TURN =
  'Antes de nada: en este primer turno NO investigues, no busques en internet, no leas skills ni archivos, no escribas ni cambies archivos y no uses ninguna herramienta. ' +
  'Responde solo con un párrafo breve, de tres o cuatro frases, con tu análisis de la idea como carrusel de Instagram (qué promete la portada, a quién le sirve, qué ángulo ves, cuántas láminas más o menos y qué le falta) y termina con esta pregunta, tal cual y en su propia línea: ¿Empiezo a crear el carrusel? ' +
  'Cuando responda que sí, arranca el proceso completo (skill carousel). Si te corrige o añade algo, ajusta el párrafo y vuelve a preguntar: no empieces hasta su sí.';
const CAROUSEL_FIRST_PICK =
  'Antes de nada: en este primer turno solo puedes leer, sin cambiar nada: el tablero de ideas (tools/ideas.py show), el perfil de audiencia (config/audience.json), los títulos de lo que ya hizo (videos/*/title.txt) y, si partes de un video, su guion. No busques en internet, no escribas ni cambies archivos. ' +
  'Responde con una o dos frases de análisis y luego 3 propuestas de carrusel numeradas, la que recomiendas primero. Cada una: un título corto en negrita, de qué va en una frase, a quién le pega y el texto de la portada entre comillas, con cuántas láminas. ' +
  'Termina con esta pregunta, tal cual y en su propia línea: ¿Con cuál empezamos? ' +
  'Cuando elija una (o la corrija o combine), actualiza title.txt con ese tema y arranca el proceso completo (skill carousel). Si ninguna le convence, propone otras 3 distintas y vuelve a preguntar.';
// What Nuevo reel or Nuevo carrusel sends (the app's page, or the web's through a job of the motor): the publication is
// made and the message its agent gets first is returned (the caller sends it in the conversation it wants). brief: what
// the agent gets besides his message when he started from a card (Usar una idea guardada…).
export type NewPublication = {kind?: unknown; text?: unknown; brief?: unknown; context?: unknown; style?: unknown; videoFormat?: unknown; clips?: unknown; from?: unknown};
export async function startPublication(body: NewPublication, onInstalled?: (slug: string, ok: boolean, log: string) => void, project?: string) {
  const {text, brief, context} = body;
  const ctx = (context && typeof context === 'object' ? context : {}) as Partial<UiContext>;
  const asked = typeof brief === 'string' && brief.trim() ? brief.trim().slice(0, 4000) : '';
  if (body.kind === 'carousel') {
    const {slug, title, style, from} = await createCarousel(text, body.style, body.from, onInstalled, project);
    const fromTitle = from ? inProject(project, () => videoTitle(from)) : null;
    const source = from ? ` Parte del video «${fromTitle ?? from}» (videos/${from}/: su guion en audio/vo.txt, su caption en caption.md; queda en from.txt): úsalo como insumo, sin cambiar ese video.` : '';
    const note = `[Carrusel nuevo: acabo de crear videos/${slug}/ desde carousel-template/ (kind.txt = carousel) a partir de este mensaje, con el título «${title}» (en title.txt) y el estilo «${style.name}» (styles/${style.id}/style.json, en style.txt), en 4:5 (1080×1350).${source} npm install corre en segundo plano: no renderices hasta que exista node_modules/.bin/remotion.]\n\n${asked ? `[${CAROUSEL_FIRST_PICK}]\n\n[Lo que pidió al empezar (él solo ve su mensaje): ${asked}]` : `[${CAROUSEL_FIRST_TURN}]`}`;
    return {slug, title, kind: 'carousel' as const, input: {text: text as string, context: {...ctx, page: 'carousel' as const, slug}, note}};
  }
  const {slug, title, style, kind, uploaded} = await create(text, body.style, body.videoFormat, body.clips, onInstalled, project);
  const note = `[Video nuevo: acabo de crear videos/${slug}/ desde ${style.template}/ a partir de este mensaje, con el título «${title}» (en title.txt), el estilo «${style.name}» (styles/${style.id}/style.json, en style.txt)${style.ready ? '' : style.skill ? `; su skill: ${style.skill}, sobre la plantilla ${style.template}/` : `, que aún no tiene skill ni plantilla propias: su aspecto sale de su style.json, sobre la plantilla ${style.template}/`}${kind ? ` y el formato «${kind.name}» (formats/${kind.id}/format.json, en format.txt${kind.skill ? `; su skill: ${kind.skill}` : ''})` : ''}.${uploaded.length ? ` Subió su grabación: ${uploaded.map((n) => `footage/${n}`).join(', ')}.` : ''} npm install corre en segundo plano: no renderices ni hagas stills hasta que exista node_modules/.bin/remotion.]\n\n${asked ? `[${FIRST_PICK}]\n\n[Lo que pidió al empezar (él solo ve su mensaje): ${asked}]` : `[${FIRST_TURN}]`}`;
  return {slug, title, kind: 'video' as const, input: {text: text as string, context: {...ctx, page: 'reel' as const, slug}, note}};
}
