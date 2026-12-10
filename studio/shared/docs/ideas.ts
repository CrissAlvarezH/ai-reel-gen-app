// Ideas de contenido: a project's board (its ideas.json), as rules on the document alone, no disk. The app's
// server/ideas.ts reads and writes the file around them; the account's web (ai-reel-gen-cloud copies shared/docs/ as it
// is, see its web/copied.json) does the same on the synced document. Content verticals on top, and lists holding cards
// in order. Lists and verticals can be named by id or by name, which is why their names are unique; cards only by id.
import {createHash, randomBytes} from 'node:crypto';
import {IDEA_COLORS, IDEA_ICONS, type Idea, type IdeaColor, type IdeaIcon, type IdeaList, type IdeasBoard, type IdeaVertical} from '../types.ts';
import {bad} from './errors.ts';

export const DEFAULT_LISTS = ['Borrador', 'Descartado', 'Listo para grabar', 'Publicado'];

const newId = () => randomBytes(4).toString('hex');
// The id of what has none yet (the default lists, a hand-edited entry): the same on every read, since the document may
// not get written until the next change, and the page sends back the ids it was given.
const stableId = (seed: string) => createHash('md5').update(seed).digest('hex').slice(0, 8);
const idOf = (v: unknown, seed: string) => (typeof v === 'string' && v ? v : stableId(seed));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// The board from the parsed document; undefined: there is none yet, so the default lists. Forgiving of hand edits:
// what can't be read as a card, list or vertical is left out. Verticals were first called categories, without a
// description: such a document is read as it is, and the next change writes it with the new names. One that isn't
// an object stops here (whereFrom names it), so the next change doesn't write an empty board over his ideas.
export function readBoard(raw: unknown, whereFrom = 'ideas.json'): IdeasBoard {
  if (raw === undefined) return {verticals: [], lists: DEFAULT_LISTS.map((name) => ({id: stableId(name), name, cards: []}))};
  if (!isObj(raw)) throw bad(`no se puede leer ${whereFrom}: arréglalo o bórralo`, 500);
  const rawVerticals = raw.verticals ?? raw.categories;
  const verticals: IdeaVertical[] = (Array.isArray(rawVerticals) ? rawVerticals : []).filter(isObj).flatMap((c, i) => {
    if (typeof c.name !== 'string' || !c.name.trim()) return [];
    return [{id: idOf(c.id, c.name), name: c.name, description: typeof c.description === 'string' ? c.description : '', color: IDEA_COLORS.includes(c.color as IdeaColor) ? (c.color as IdeaColor) : IDEA_COLORS[i % IDEA_COLORS.length], icon: IDEA_ICONS.includes(c.icon as IdeaIcon) ? (c.icon as IdeaIcon) : IDEA_ICONS[0]}];
  });
  const known = new Set(verticals.map((c) => c.id));
  const card = (c: Record<string, unknown>): Idea[] => {
    if (typeof c.title !== 'string' || !c.title.trim()) return [];
    // Cards could first have several verticals (or categories): such a card keeps the first.
    const old = c.verticals ?? c.categories;
    const own = c.vertical !== undefined ? [c.vertical] : Array.isArray(old) ? old : [];
    return [
      {
        id: idOf(c.id, c.title),
        title: c.title,
        notes: typeof c.notes === 'string' ? c.notes : '',
        vertical: own.find((x): x is string => typeof x === 'string' && known.has(x)) ?? null,
        created: Number(c.created) || 0,
        updated: Number(c.updated) || 0,
      },
    ];
  };
  const lists: IdeaList[] = (Array.isArray(raw.lists) ? raw.lists : []).filter(isObj).flatMap((l) => {
    if (typeof l.name !== 'string' || !l.name.trim()) return [];
    return [{id: idOf(l.id, l.name), name: l.name, cards: (Array.isArray(l.cards) ? l.cards : []).filter(isObj).flatMap(card)}];
  });
  return {verticals, lists};
}

/* ───── Reading what comes in ───── */

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const nameOf = (v: unknown, what: string) => {
  const n = text(v, 60).replace(/\s+/g, ' ');
  if (!n) throw bad(`ponle un nombre a la ${what}`);
  return n;
};
const titleOf = (v: unknown) => {
  const t = text(v, 300);
  if (!t) throw bad('la idea necesita un título');
  return t;
};
const colorOf = (v: unknown) => {
  if (!IDEA_COLORS.includes(v as IdeaColor)) throw bad(`color no válido: usa ${IDEA_COLORS.join(', ')}`);
  return v as IdeaColor;
};
const iconOf = (v: unknown) => {
  if (!IDEA_ICONS.includes(v as IdeaIcon)) throw bad(`icono no válido: usa ${IDEA_ICONS.join(', ')}`);
  return v as IdeaIcon;
};
// A list or vertical by its id or its name (without caring for accents or capitals).
function find<T extends {id: string; name: string}>(items: T[], ref: unknown, what: string) {
  const r = norm(String(ref ?? '').trim());
  const hit = items.find((i) => i.id === ref) ?? items.find((i) => norm(i.name) === r);
  if (!hit) throw bad(`no existe la ${what} «${String(ref)}». Hay: ${items.map((i) => i.name).join(', ') || 'ninguna'}`, 404);
  return hit;
}
const unique = (items: {id: string; name: string}[], name: string, what: string, self?: string) => {
  if (items.some((i) => i.id !== self && norm(i.name) === norm(name))) throw bad(`ya hay una ${what} «${name}»`, 409);
};
// A card's vertical: by id or name; null or nothing, none.
const verticalOf = (b: IdeasBoard, v: unknown) => (v === null || v === '' ? null : find(b.verticals, v, 'vertical').id);
function cardIn(b: IdeasBoard, id: string) {
  for (const list of b.lists) {
    const i = list.cards.findIndex((c) => c.id === id);
    if (i >= 0) return {list, i, card: list.cards[i]};
  }
  throw bad(`no existe la idea ${id}`, 404);
}
// Where something goes in an array: before the item with that id, first (top), or last.
function indexFor(items: {id: string}[], before: unknown, top: unknown, what: string) {
  if (top === true) return 0;
  if (before === undefined || before === null) return items.length;
  const i = items.findIndex((x) => x.id === before);
  if (i < 0) throw bad(`${what} «${String(before)}» no está ahí`);
  return i;
}

/* ───── Changes: each one edits the board in place ───── */

type Input = Record<string, unknown>;

export function addCard(b: IdeasBoard, input: Input) {
  if (!b.lists.length) throw bad('el tablero no tiene listas: crea una primero');
  const list = input.list === undefined || input.list === null ? b.lists[0] : find(b.lists, input.list, 'lista');
  const now = Date.now();
  const card: Idea = {id: newId(), title: titleOf(input.title), notes: text(input.notes, 20000), vertical: input.vertical === undefined ? null : verticalOf(b, input.vertical), created: now, updated: now};
  list.cards.splice(indexFor(list.cards, input.before, input.top, 'la idea'), 0, card);
}

export function editCard(b: IdeasBoard, id: string, input: Input) {
  const {card} = cardIn(b, id);
  if (input.title !== undefined) card.title = titleOf(input.title);
  if (input.notes !== undefined) card.notes = text(input.notes, 20000);
  if (input.vertical !== undefined) card.vertical = verticalOf(b, input.vertical);
  card.updated = Date.now();
}

// To another place, in its list or another one: before a card of that list, first (top), or last.
export function moveCard(b: IdeasBoard, id: string, input: Input) {
  const from = cardIn(b, id);
  const to = input.list === undefined || input.list === null ? from.list : find(b.lists, input.list, 'lista');
  if (input.before === id) return; // right before itself: it stays where it is
  const rest = to.cards.filter((c) => c.id !== id);
  const at = indexFor(rest, input.before, input.top, 'la idea');
  from.list.cards.splice(from.i, 1);
  to.cards.splice(at, 0, from.card);
  if (to !== from.list) from.card.updated = Date.now();
}

export function removeCard(b: IdeasBoard, id: string) {
  const {list, i} = cardIn(b, id);
  list.cards.splice(i, 1);
}

export function addList(b: IdeasBoard, input: Input) {
  const name = nameOf(input.name, 'lista');
  unique(b.lists, name, 'lista');
  const before = input.before === undefined || input.before === null ? null : find(b.lists, input.before, 'lista').id;
  b.lists.splice(indexFor(b.lists, before, input.top, 'la lista'), 0, {id: newId(), name, cards: []});
}

export function renameList(b: IdeasBoard, ref: string, nameIn: unknown) {
  const list = find(b.lists, ref, 'lista');
  const name = nameOf(nameIn, 'lista');
  unique(b.lists, name, 'lista', list.id);
  list.name = name;
}

export function moveList(b: IdeasBoard, ref: string, input: Input) {
  const list = find(b.lists, ref, 'lista');
  const before = input.before === undefined || input.before === null ? null : find(b.lists, input.before, 'lista').id;
  if (before === list.id) return;
  const rest = b.lists.filter((l) => l !== list);
  rest.splice(indexFor(rest, before, input.top, 'la lista'), 0, list);
  b.lists = rest;
}

// A list with cards goes only if the caller says what happens to them: moved to another list (moveTo), or deleted
// with it (withCards).
export function removeList(b: IdeasBoard, ref: string, opts: {moveTo?: unknown; withCards?: boolean}) {
  const list = find(b.lists, ref, 'lista');
  if (opts.moveTo !== undefined) {
    const to = find(b.lists, opts.moveTo, 'lista');
    if (to === list) throw bad('elige otra lista para sus ideas');
    to.cards.push(...list.cards);
  } else if (list.cards.length && !opts.withCards) {
    throw bad(`«${list.name}» tiene ${list.cards.length} ${list.cards.length === 1 ? 'idea' : 'ideas'}: di a qué lista pasarlas o si se borran con ella`, 409);
  }
  b.lists = b.lists.filter((l) => l !== list);
}

export function addVertical(b: IdeasBoard, input: Input) {
  const name = nameOf(input.name, 'vertical');
  unique(b.verticals, name, 'vertical');
  // Without a colour, the first one the board isn't using yet.
  const free = IDEA_COLORS.find((c) => !b.verticals.some((x) => x.color === c)) ?? IDEA_COLORS[b.verticals.length % IDEA_COLORS.length];
  b.verticals.push({id: newId(), name, description: text(input.description, 2000), color: input.color === undefined ? free : colorOf(input.color), icon: input.icon === undefined ? IDEA_ICONS[0] : iconOf(input.icon)});
}

export function editVertical(b: IdeasBoard, ref: string, input: Input) {
  const vertical = find(b.verticals, ref, 'vertical');
  if (input.name !== undefined) {
    const name = nameOf(input.name, 'vertical');
    unique(b.verticals, name, 'vertical', vertical.id);
    vertical.name = name;
  }
  if (input.description !== undefined) vertical.description = text(input.description, 2000);
  if (input.color !== undefined) vertical.color = colorOf(input.color);
  if (input.icon !== undefined) vertical.icon = iconOf(input.icon);
}

// The cards stay, without it.
export function removeVertical(b: IdeasBoard, ref: string) {
  const {id} = find(b.verticals, ref, 'vertical');
  b.verticals = b.verticals.filter((c) => c.id !== id);
  for (const list of b.lists) for (const card of list.cards) if (card.vertical === id) card.vertical = null;
}
