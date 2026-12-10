// What may leave this computer and what may land on it: the allow-list of the cloud's docs/studio-cloud.md §7, the
// groups the Ajustes switches turn on and off, and a sync job's scope. Pure on purpose: the same rules judge what we
// upload and what the cloud sends back, and anything not listed here stays out.
import type {SyncGroupId} from '../shared/types.ts';

export const GROUPS: SyncGroupId[] = ['videos', 'ideas', 'settings', 'sources', 'reels', 'research', 'automations', 'audit', 'styles'];
export const isGroup = (v: unknown): v is SyncGroupId => GROUPS.includes(v as SyncGroupId);

export const DOC_LIMIT = 512 * 1024;
export const FILE_LIMIT = 300 * 1024 * 1024; // a render can weigh what Instagram takes (300 MB)

export type Channel = 'project' | 'shared';
export type Storage = 'doc' | 'blob';
export type Classified = {group: SyncGroupId; storage: Storage};

const SETTINGS_DOCS = new Set(['profile', 'voice', 'audience', 'images', 'social', 'account', 'chat', 'checks', 'research'].map((n) => `config/${n}.json`));
const REEL_FILE = /^(account\.json|avatar\.jpg|reel\.json|meta\.json|transcript\.json|analysis\.json|insights\.json|thumb\.jpg|hook\.jpg|sheet_\d+\.jpg)$/;
// Investigación: research.json and each video's reel.json and analysis.json are documents (the page reads them all at
// once); the rest of what's worth keeping of a video, files.
const RESEARCH_DOC = /^research\/[0-9a-f]{8}\/(research\.json|videos\/[^/]+\/(reel|analysis)\.json)$/;
const RESEARCH_REEL = /^research\/[0-9a-f]{8}\/videos\/[^/]+\/(meta\.json|transcript\.json|thumb\.jpg|hook\.jpg|sheet_\d+\.jpg)$/;
const VIDEO = /^videos\/([a-z0-9][a-z0-9-]{0,60})\/(.+)$/;
// The agent's conversations (shared/docs/chats.ts), one file per video and the general one, with the videos: the web's
// chat reads them, and his other computers see what was said there. Files, not documents: a long conversation passes
// what a document may weigh.
const CHAT = /^chats\/(_general|[a-z0-9][a-z0-9-]{0,60})\.json$/;
const JUNK_FILE = /(\.pyc|\.tmp)$/i;
// Of a video's out/, what the web shows and publishes: each render (out/<name>.mp4, not the .raw.mp4 it's made from),
// its cover, and a carousel's versions (out/vN/: version.json and its slides). Boards and test stills stay here.
export const RENDER = /^out\/(?:[^/]+\.mp4|miniatura\.(?:png|jpe?g|webp)|v\d+\/(?:version\.json|\d{2,3}\.png))$/i;

// A path from either side, before anything else looks at it: relative, with forward slashes, in NFC, and without any
// way out of the project. Dotfiles are never synced, which also rules out every .env*.
export function validPath(rel: unknown): rel is string {
  if (typeof rel !== 'string' || !rel || rel.length > 512 || rel !== rel.normalize('NFC')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\\:\x00-\x1f]/.test(rel) || rel.startsWith('/')) return false;
  return rel.split('/').every((s) => s && !s.startsWith('.') && !s.endsWith('.') && !s.endsWith(' ') && s !== 'node_modules' && s !== '__pycache__');
}

function videoFile(rest: string) {
  const parts = rest.split('/');
  const name = parts.at(-1)!;
  if (JUNK_FILE.test(name) || /\.raw\.mp4$/i.test(name)) return false;
  if (parts[0] === 'out') return RENDER.test(rest);
  if (parts[0] === 'footage') return false;
  // mix.wav is what the render plays: without it a video brought to another computer doesn't render.
  return !(parts[0] === 'public' && parts.length === 2 && ((/\.wav$/i.test(name) && name !== 'mix.wav') || name === 'footage.mp4'));
}

function projectFile(rel: string): Classified | null {
  if (SETTINGS_DOCS.has(rel)) return {group: 'settings', storage: 'doc'};
  if (rel === 'ideas.json') return {group: 'ideas', storage: 'doc'};
  if (rel === 'automations.json' || /^automation-memory\/[0-9a-f]{8}\.json$/.test(rel)) return {group: 'automations', storage: 'doc'};
  if (rel === 'fact-audit.json') return {group: 'audit', storage: 'doc'};
  if (rel === 'sources/sources.json' || rel === 'sources/items.json') return {group: 'sources', storage: 'doc'};
  if (/^avatar\.(png|jpg|webp)$/.test(rel)) return {group: 'settings', storage: 'blob'};
  if (CHAT.test(rel)) return {group: 'videos', storage: 'blob'};
  if (/^sources\/items\/[^/]+\.md$/.test(rel)) return {group: 'sources', storage: 'blob'};
  const v = VIDEO.exec(rel);
  if (v) return videoFile(v[2]) ? {group: 'videos', storage: 'blob'} : null;
  if (/^(account|inspiration)\//.test(rel) && REEL_FILE.test(rel.split('/').at(-1)!)) return {group: 'reels', storage: 'blob'};
  // Investigación: the research and what it found, like Inspiración's reels (the MP4 and WAV stay out).
  if (RESEARCH_DOC.test(rel)) return {group: 'research', storage: 'doc'};
  if (RESEARCH_REEL.test(rel)) return {group: 'research', storage: 'blob'};
  return null;
}

// builtin: "styles/<id>" and "formats/<id>" the app itself ships. Those come with every install, so they don't travel.
function sharedFile(rel: string, builtin: ReadonlySet<string>): Classified | null {
  if (rel === 'LESSONS.md') return {group: 'styles', storage: 'blob'};
  const m = /^((?:styles|formats)\/[^/]+)\/.+$/.exec(rel);
  if (!m || builtin.has(m[1])) return null;
  const parts = rel.split('/');
  return parts.includes('out') || JUNK_FILE.test(parts.at(-1)!) ? null : {group: 'styles', storage: 'blob'};
}

export const classify = (rel: unknown, channel: Channel, builtin: ReadonlySet<string> = new Set()): Classified | null =>
  validPath(rel) ? (channel === 'project' ? projectFile(rel) : sharedFile(rel, builtin)) : null;

// Directories the walk doesn't go into: none of what's inside could be on the list, and node_modules alone is gigabytes.
export function pruned(rel: string, channel: Channel) {
  const parts = rel.split('/');
  const name = parts.at(-1)!;
  if (name.startsWith('.') || name === 'node_modules' || name === '__pycache__') return true;
  if (channel === 'shared') return name === 'out';
  return (parts.length === 3 && parts[0] === 'videos' && name === 'footage') || (parts.length === 4 && parts[2] === 'out' && !/^v\d+$/.test(name));
}

/* ───── Scopes ───── */

// chats: only the conversations (each one goes up a few seconds after it changes, like a document).
export type Scope = {kind: 'full'} | {kind: 'group'; group: SyncGroupId} | {kind: 'video'; slug: string} | {kind: 'chats'};

export function parseScope(v: unknown): Scope | null {
  if (v === undefined || v === 'full') return {kind: 'full'};
  if (v === 'chats') return {kind: 'chats'};
  if (typeof v !== 'string') return null;
  const [kind, value, extra] = v.split(':');
  if (extra !== undefined) return null;
  if (kind === 'group' && isGroup(value)) return {kind, group: value};
  if (kind === 'video' && /^[a-z0-9][a-z0-9-]{0,60}$/.test(value ?? '')) return {kind, slug: value};
  return null;
}

export const scopeKey = (s: Scope) => (s.kind === 'full' ? 'full' : s.kind === 'chats' ? 'chats' : s.kind === 'group' ? `group:${s.group}` : `video:${s.slug}`);
// The group a scope belongs to (null: every group).
export const groupOf = (s: Scope): SyncGroupId | null => (s.kind === 'video' || s.kind === 'chats' ? 'videos' : s.kind === 'group' ? s.group : null);

// Whether a job of scope a already does everything a job of scope b would.
export function covers(a: string, b: string) {
  return a === b || a === 'full' || (a === 'group:videos' && (b.startsWith('video:') || b === 'chats'));
}

export const videoOf = (rel: string) => VIDEO.exec(rel)?.[1] ?? null;
export const chatOf = (rel: string) => CHAT.exec(rel)?.[1] ?? null;

export function inScope(rel: string, group: SyncGroupId, scope: Scope) {
  if (scope.kind === 'full') return true;
  if (scope.kind === 'group') return group === scope.group;
  if (scope.kind === 'chats') return chatOf(rel) !== null;
  return videoOf(rel) === scope.slug || chatOf(rel) === scope.slug;
}

// Where a walk has to start, relative to the channel's folder: a scope only looks at its own part of the disk.
export function startsOf(scope: Scope, channel: Channel): string[] {
  if (channel === 'shared') return ['LESSONS.md', 'styles', 'formats'];
  const top = ['ideas.json', 'automations.json', 'fact-audit.json', 'avatar.png', 'avatar.jpg', 'avatar.webp'];
  if (scope.kind === 'video') return [`videos/${scope.slug}`, `chats/${scope.slug}.json`];
  if (scope.kind === 'chats') return ['chats'];
  if (scope.kind === 'full') return [...top, 'config', 'sources', 'account', 'inspiration', 'research', 'automation-memory', 'videos', 'chats'];
  const of: Record<SyncGroupId, string[]> = {
    videos: ['videos', 'chats'],
    ideas: ['ideas.json'],
    settings: ['config', 'avatar.png', 'avatar.jpg', 'avatar.webp'],
    sources: ['sources'],
    reels: ['account', 'inspiration'],
    research: ['research'],
    automations: ['automations.json', 'automation-memory'],
    audit: ['fact-audit.json'],
    styles: [],
  };
  return of[scope.group];
}
