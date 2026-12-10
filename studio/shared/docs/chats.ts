// The agent's conversations as they're kept: one file per key (a video's slug, or _general for the library's) in the
// project's chats/, with all its conversations (the tabs) and which one is open. The app's server (server/chat.ts) runs
// the turns and writes them; the account's web (ai-reel-gen-cloud, which copies shared/docs/) reads the synced file
// with these same rules and adds what a turn the motor is running has reported (ChatTurnReport).
import type {ChatContext, ChatItem, ChatMeta, ChatTurnReport} from '../types.ts';

// agent: the CLI whose session sessionId is (missing: Claude Code, from before there was a choice).
// model / effort: chosen in its message box ('' = the CLI's default). context: how full it was after its last turn.
// briefing: it just moved to a video, so its next turn is told the video's instructions; moveTold: its agent knows it can move.
export type Chat = {id: string; sessionId: string | null; agent?: string; items: ChatItem[]; created: number; seenAt?: number; closed?: boolean; model?: string; effort?: string; mode?: string; context?: ChatContext; briefing?: boolean; moveTold?: boolean};
export type Store = {active: string; chats: Chat[]};

// The general conversation, used from the library (not tied to a video). Slugs can't start with "_", so no clash.
export const GENERAL = '_general';
const SLUG = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const isChatKey = (k: unknown): k is string => k === GENERAL || (typeof k === 'string' && SLUG.test(k));
// A conversation's id (newChatId: the time and a counter, in base 36).
export const CHAT_ID = /^[0-9a-z]{4,40}$/;
// Where a key's conversations are, from the project's folder (synced with the videos).
export const CHATS_DIR = 'chats';
export const chatPath = (key: string) => `${CHATS_DIR}/${key}.json`;
export const keyOfChatPath = (p: string) => /^chats\/(_general|[a-z0-9][a-z0-9-]{0,60})\.json$/.exec(p)?.[1] ?? null;

let seq = 0;
export const newChatId = () => `${Date.now().toString(36)}${(seq++ % 1296).toString(36).padStart(2, '0')}`;
export const blankChat = (id = newChatId()): Chat => ({id, sessionId: null, items: [], created: Date.now()});

// A store as its file has it (raw: the parsed JSON; anything else is none). old: it's from before tabs, one
// conversation {sessionId, items, seenAt}: the app saves it in the new shape so its id holds from now on.
export function readStore(raw: unknown): {store: Store; old: boolean} {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Partial<Store> & {sessionId?: string | null; items?: ChatItem[]; seenAt?: number};
  if (!Array.isArray(r.chats)) {
    const items = Array.isArray(r.items) ? r.items : [];
    const c: Chat = {...blankChat(), sessionId: r.sessionId ?? null, items, seenAt: r.seenAt, created: items[0]?.ts ?? Date.now()};
    return {store: {active: c.id, chats: [c]}, old: true};
  }
  const store = {active: typeof r.active === 'string' ? r.active : '', chats: r.chats.filter((c): c is Chat => !!c && typeof c === 'object' && typeof c.id === 'string').map((c) => ({...c, items: Array.isArray(c.items) ? c.items : []}))};
  if (!store.chats.length) store.chats.push(blankChat());
  if (!store.chats.some((c) => c.id === store.active && !c.closed)) store.active = (store.chats.findLast((c) => !c.closed) ?? store.chats.at(-1)!).id;
  return {store, old: false};
}

// A conversation's name: its first message.
export function titleOf(c: Pick<Chat, 'items'>) {
  const first = c.items.find((i) => i.role === 'user');
  if (!first || first.role !== 'user') return null;
  const t =
    first.text.replace(/\s+/g, ' ').trim() ||
    (first.comments?.length ? `${first.comments.length} comentario${first.comments.length > 1 ? 's' : ''} ${first.comments.some((c) => c.slide) ? 'en las láminas' : 'en el timeline'}` : '') ||
    (first.ideas?.length ? `Idea: ${first.ideas.map((i) => i.title).join(', ')}` : '') ||
    (first.refs?.length ? (first.refs.every((r) => r.own) ? `Sobre: ${first.refs.map((r) => r.label || r.code).join(', ')}` : `Referencia: ${first.refs.map((r) => `@${r.account}`).join(', ')}`) : '');
  return t.length > 60 ? `${t.slice(0, 60)}…` : t;
}
export const lastTsOf = (c: Pick<Chat, 'items'>) => c.items.at(-1)?.ts ?? null;
export const unreadOf = (c: Pick<Chat, 'items' | 'seenAt'>) => {
  const last = c.items.at(-1);
  return !!last && last.role !== 'user' && last.ts > (c.seenAt ?? 0);
};
// The CLI whose session a conversation is (one from before there was a choice: Claude Code).
export const agentOf = (c: Pick<Chat, 'sessionId' | 'agent'>) => (c.sessionId ? (c.agent ?? 'claude') : null);
export const metaOf = (c: Chat, running: boolean): ChatMeta => ({id: c.id, title: titleOf(c), created: c.created, lastTs: lastTsOf(c), running, unread: unreadOf(c), closed: !!c.closed, agent: agentOf(c)});

// The items of a conversation with what a turn reported that its file doesn't have yet (by id: once the file comes
// with them, nothing is added twice).
export function withTurn(items: ChatItem[], turn: ChatItem[]) {
  const have = new Set(items.map((i) => i.id));
  return [...items, ...turn.filter((i) => !have.has(i.id))];
}

// What a report of a turn may weigh (the account keeps it as its job's progress): the live text's end, each item's
// long parts cut, and the oldest items left out (omitted) until it fits. The file brings them all when it syncs.
export const MAX_REPORT = 32 * 1024;
const cut = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : s);
export function fitReport(r: ChatTurnReport, max = MAX_REPORT): ChatTurnReport {
  const items = r.items.map((i): ChatItem => {
    if (i.role === 'tool') return {...i, result: cut(i.result, 600)};
    if (i.role === 'permission') return {...i, detail: cut(i.detail, 600)};
    if (i.role === 'assistant' || i.role === 'status') return {...i, text: cut(i.text, 8000)!};
    if (i.role === 'user') return {...i, text: cut(i.text, 8000)!, comments: []};
    return i;
  });
  const out: ChatTurnReport = {...r, live: r.live.length > 6000 ? `…${r.live.slice(-6000)}` : r.live, items};
  let omitted = r.omitted ?? 0;
  while (JSON.stringify(out).length > max && out.items.length > 1) {
    out.items = out.items.slice(1);
    omitted++;
  }
  return omitted ? {...out, omitted} : out;
}
