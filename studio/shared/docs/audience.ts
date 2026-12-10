// Perfil de audiencia (a project's config/audience.json) as rules on the document alone: the app's server/audience.ts
// reads and writes the file around them, and the account's web does the same on the synced document (it copies
// shared/docs/ as it is). The "who" isn't in it: it's the profile's audience (config/profile.json).
import type {Audience, AudienceLevels, AudienceWant} from '../types.ts';

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v: unknown) => (Array.isArray(v) ? v : []);
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export const readWant = (v: unknown): AudienceWant => {
  const o = obj(v);
  return {want: str(o.want, 300), so1: str(o.so1, 300), so2: str(o.so2, 300)};
};
const LEVELS = ['unaware', 'problemAware', 'solutionAware', 'productAware'] as const;
export const readLevels = (v: unknown): AudienceLevels => {
  const o = obj(v);
  return {problem: str(o.problem, 200), ...(Object.fromEntries(LEVELS.map((k) => [k, str(o[k], 400)])) as Omit<AudienceLevels, 'problem'>)};
};

// The document as the page shows it, forgiving of hand edits; who: the profile's audience.
export function readAudience(raw: unknown, who: string): Audience {
  const o = obj(raw);
  const p = obj(o.product);
  return {
    who,
    result: str(o.result, 300),
    product: {what: str(p.what, 300), price: str(p.price, 100), problems: str(p.problems, 1000)},
    wants: arr(o.wants).map(readWant).filter((w) => w.want || w.so1 || w.so2).slice(0, 100),
    problems: [...new Set(arr(o.problems).map((x) => str(x, 200)).filter(Boolean))].slice(0, 50),
    levels: arr(o.levels).map(readLevels).filter((l) => l.problem).slice(0, 20),
    onboarded: o.onboarded === true,
  };
}

// What saving `input` over `current` writes: the document, and the profile's new audience when the "who" changed
// (null: it didn't).
export function mergeAudience(current: Audience, input: unknown): {doc: Omit<Audience, 'who'>; who: string | null} {
  const i = obj(input);
  const {who: _, ...doc} = readAudience({...current, ...i}, '');
  return {doc, who: typeof i.who === 'string' && i.who.trim() !== current.who ? i.who : null};
}
