// Ideas de contenido: each project's board of video ideas, in projects/<id>/ideas.json. Content verticals on top, and
// lists (states: Borrador, Listo para grabar…) holding cards in order, the order of the arrays. The page and the
// agent (tools/ideas.py) both come through here, one synchronous change at a time, and get the whole board back.
//
// A project is passed explicitly when the caller may be in another one than the open project: an agent keeps
// working in its own after he switches (its tool sends REEL_STUDIO_PROJECT). Lists and verticals can be named
// by id or by name, which is why their names are unique within the board; cards only by id.
import fs from 'node:fs';
import path from 'node:path';
import {IDEA_COLORS, IDEA_ICONS, type IdeaRef, type IdeasBoard} from '../shared/types.ts';
import * as doc from '../shared/docs/ideas.ts';
import {readJson, writeJson} from './platform.ts';
import {bad} from '../shared/docs/errors.ts';
import {PROJECT, ROOT, listProjects, projectDir} from './workspace.ts';

// The board's rules are in shared/docs/ideas.ts (the account's web uses the same ones); this is the file around them.

function fileOf(project?: string) {
  const id = project || PROJECT;
  if (!listProjects().some((p) => p.id === id)) throw bad(`no existe el proyecto «${id}»`, 404);
  return path.join(projectDir(id), 'ideas.json');
}

// The board. A project without a file starts with the default lists; a file that can't be read stops here, so
// the next change doesn't write an empty board over his ideas.
export function board(project?: string): IdeasBoard {
  const file = fileOf(project);
  return doc.readBoard(fs.existsSync(file) ? readJson<unknown>(file) : undefined, path.relative(ROOT, file));
}

function change(project: string | undefined, fn: (b: IdeasBoard) => void) {
  const b = board(project);
  fn(b);
  writeJson(fileOf(project), b);
  return b;
}

/* ───── Cards ───── */

export const addCard = (project: string | undefined, input: Record<string, unknown>) => change(project, (b) => doc.addCard(b, input));
export const editCard = (project: string | undefined, id: string, input: Record<string, unknown>) => change(project, (b) => doc.editCard(b, id, input));
export const moveCard = (project: string | undefined, id: string, input: Record<string, unknown>) => change(project, (b) => doc.moveCard(b, id, input));
export const removeCard = (project: string | undefined, id: string) => change(project, (b) => doc.removeCard(b, id));

/* ───── Lists ───── */

export const addList = (project: string | undefined, input: Record<string, unknown>) => change(project, (b) => doc.addList(b, input));
export const renameList = (project: string | undefined, ref: string, nameIn: unknown) => change(project, (b) => doc.renameList(b, ref, nameIn));
export const moveList = (project: string | undefined, ref: string, input: Record<string, unknown>) => change(project, (b) => doc.moveList(b, ref, input));
export const removeList = (project: string | undefined, ref: string, opts: {moveTo?: unknown; withCards?: boolean}) => change(project, (b) => doc.removeList(b, ref, opts));

/* ───── Verticals ───── */

export const addVertical = (project: string | undefined, input: Record<string, unknown>) => change(project, (b) => doc.addVertical(b, input));
export const editVertical = (project: string | undefined, ref: string, input: Record<string, unknown>) => change(project, (b) => doc.editVertical(b, ref, input));
export const removeVertical = (project: string | undefined, ref: string) => change(project, (b) => doc.removeVertical(b, ref));

/* ───── For the agent ───── */

// How the agent uses the board (run: the command that runs tools/ideas.py, see chat.ts).
// Ideas attached to a message of the general conversation: those still on the board, with the title they have now.
export function validIdeaRefs(refs: unknown): IdeaRef[] {
  if (!Array.isArray(refs)) return [];
  const cards = board().lists.flatMap((l) => l.cards);
  const ids = new Set(refs.map((r) => (r as IdeaRef | null)?.id));
  return cards.filter((c) => ids.has(c.id)).map((c) => ({id: c.id, title: c.title}));
}

export function ideaRefsText(refs: IdeaRef[]) {
  if (!refs.length) return '';
  const b = board();
  const lines = refs.flatMap((r) => {
    const list = b.lists.find((l) => l.cards.some((c) => c.id === r.id));
    const card = list?.cards.find((c) => c.id === r.id);
    if (!list || !card) return [];
    const vertical = b.verticals.find((v) => v.id === card.vertical);
    return [`- «${card.title}» (id ${card.id}) · lista: ${list.name} · vertical: ${vertical ? `${vertical.name} (${vertical.description || 'sin descripción'})` : 'ninguna'}\n  Notas: ${card.notes.trim() || '(sin notas)'}`];
  });
  return `Ideas de contenido que adjuntó a este mensaje, tal como están ahora en el tablero:\n${lines.join('\n')}`;
}

export const agentNote = (run: string) =>
  `Ideas de contenido (página del mismo nombre, debajo de Biblioteca; un tablero por proyecto, como Trello): verticales de contenido arriba (las líneas de contenido del canal, cada una con nombre, descripción e icono) y listas con tarjetas (por defecto Borrador, Descartado, Listo para grabar y Publicado). Puedes hacer todo lo que él hace ahí, siempre con ${run} (nunca editando ideas.json: la página no se enteraría): show (el tablero, con las descripciones de las verticales y los ids de las tarjetas; --json) · add "título" [--list L] [--notes "…"] [--vertical V] [--top] · edit <id> [--title "…"] [--notes "…"] [--vertical V] (una idea está en una sola vertical o en ninguna: --vertical reemplaza la que tenga; --vertical "" la quita) · move <id> [--list L] [--before <id>|--top] (sin posición, al final) · rm <id> · list add "nombre" [--before L] · list rename L "nombre" · list move L [--before M|--top] · list rm L [--to M|--with-cards] · vertical add "nombre" --description "…" --icon i [--color c] · vertical edit V [--name "…"] [--description "…"] [--icon i] [--color c] · vertical rm V (las tarjetas se quedan, sin ella). Listas y verticales van por nombre o id. Colores: ${IDEA_COLORS.join(', ')}. Iconos: ${IDEA_ICONS.join(', ')}. Una vertical se crea antes de usarla, con su descripción y el icono que mejor le vaya. Para crear o afinar ideas, sigue la skill content-ideas. Cuando propongas o clasifiques ideas, guíate por la descripción de cada vertical. Borra (tarjetas, listas con tarjetas) solo si te lo pidió.`;
