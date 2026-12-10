// A project's profile (config/profile.json, Ajustes → Perfil) as rules on the document alone: the app's
// server/config.ts reads and writes the file around them, and the account's web does the same on the synced document
// (it copies shared/docs/ as it is).
import {FPS_OPTIONS, platformFormat, type Format, type Profile} from '../types.ts';
import {bad} from './errors.ts';

export const DEFAULT_PROFILE: Profile = {
  name: '',
  language: 'español',
  platform: 'Instagram Reels',
  audience: '',
  duration: 60,
  caption: 'Gancho en las dos primeras líneas, una lista corta con los puntos del video, una pregunta y una llamada a guardarlo, unos 12 hashtags, y una línea de créditos con autor y licencia de cada imagen que lo pida.',
  notes: '',
  format: platformFormat('Instagram Reels'),
  style: null,
};

// A valid format, or undefined. Sizes are even (the H.264 encoder needs it), fps one of FPS_OPTIONS. The same check as
// scripts/new-video.mjs's (which the command line needs on its own; a test keeps the two equal).
export function cleanFormat(v: unknown): Format | undefined {
  const i = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  const even = (x: unknown) => (finite(x) ? Math.round(Math.min(4096, Math.max(240, x)) / 2) * 2 : undefined);
  const width = even(i.width);
  const height = even(i.height);
  const lufs = finite(i.lufs) ? Math.round(Math.min(-6, Math.max(-30, i.lufs)) * 10) / 10 : undefined;
  const fps = (FPS_OPTIONS as readonly unknown[]).includes(i.fps) ? (i.fps as Format['fps']) : undefined;
  return width && height && fps && lufs !== undefined ? {width, height, fps, lufs} : undefined;
}

const fields = (raw: unknown): Partial<Profile> => (raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<Profile>) : {});
const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
const num = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined);
const clean = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

// The profile from the parsed document (anything that isn't an object: none yet), with the defaults.
export function readProfile(raw: unknown): Profile {
  const p = {...DEFAULT_PROFILE, ...fields(raw)};
  return {...p, format: cleanFormat(p.format) ?? platformFormat(p.platform), style: typeof p.style === 'string' && p.style ? p.style : null};
}

// The project's default style: null to go back to the workspace's; an id must be one of the styles (styleExists).
function styleField(v: unknown, styleExists: (id: string) => boolean): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,60}$/.test(v) && styleExists(v)) return v;
  throw bad('ese estilo no existe');
}

// The profile to save: what's given over what's there; the rest stays.
export function mergeProfile(raw: unknown, input: unknown, styleExists: (id: string) => boolean): Profile {
  const i = (input ?? {}) as Record<string, unknown>;
  const next = {
    ...readProfile(raw),
    ...clean({
      name: str(i.name, 80),
      language: str(i.language, 40),
      platform: str(i.platform, 60),
      audience: str(i.audience, 300),
      duration: num(i.duration, 10, 600),
      caption: str(i.caption),
      notes: str(i.notes),
      format: cleanFormat(i.format),
      style: styleField(i.style, styleExists),
    }),
  };
  if (!next.language) next.language = DEFAULT_PROFILE.language;
  return next;
}
