// A project's voice (config/voice.json), image sources (config/images.json) and social-media scraper
// (config/social.json), set in Ajustes, as rules on the documents alone: the app's server/config.ts reads and writes
// the files around them, and the account's web does the same on the synced documents (it copies shared/docs/ as it is).
import {IMAGE_SOURCES, SOCIAL_SOURCES, type ImageSources, type SocialSourceId, type Voice} from '../types.ts';
import {bad} from './errors.ts';

const fields = <T>(raw: unknown): Partial<T> => (raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<T>) : {});
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
const num = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined);
const clean = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/* ───── Voice ───── */

export const DEFAULT_VOICE: Voice = {
  enabled: true,
  voiceId: null,
  voiceName: null,
  // The settings Cristian approved for narration (eleven_v4 a bit faster than normal, no extra style);
  // each person still chooses their own voice.
  model: 'eleven_v4',
  speed: 1.16,
  stability: 0.5,
  similarity: 0.75,
  style: 0,
  speakerBoost: true,
  wordsPerSec: 2.9, // measured with those settings; the sample in Ajustes → Voz measures each voice's own
};

// The voice from the parsed document (anything that isn't an object: none yet), with the defaults.
export const readVoice = (raw: unknown): Voice => ({...DEFAULT_VOICE, ...fields<Voice>(raw)});

// Only the fields given, each checked; the rest stays.
export const voiceFields = (input: unknown): Partial<Voice> => {
  const i = fields<Record<string, unknown>>(input);
  return clean({
    enabled: typeof i.enabled === 'boolean' ? i.enabled : undefined,
    voiceId: i.voiceId === null ? null : str(i.voiceId, 80),
    voiceName: i.voiceName === null ? null : str(i.voiceName, 120),
    model: str(i.model, 80),
    speed: num(i.speed, 0.7, 1.2),
    stability: num(i.stability, 0, 1),
    similarity: num(i.similarity, 0, 1),
    style: num(i.style, 0, 1),
    speakerBoost: typeof i.speakerBoost === 'boolean' ? i.speakerBoost : undefined,
    wordsPerSec: num(i.wordsPerSec, 0.5, 6),
  });
};

export const mergeVoice = (raw: unknown, input: unknown): Voice => ({...readVoice(raw), ...voiceFields(input)});

/* ───── Image sources ───── */

// All on except generated images (the tools in tools/ read the same file and default). Keyless sources are always on.
const DEFAULT_IMAGES = Object.fromEntries(IMAGE_SOURCES.map((s) => [s.id, s.id !== 'generated'])) as ImageSources;

export function readImages(raw: unknown): ImageSources {
  const saved = fields<ImageSources>(raw);
  return Object.fromEntries(IMAGE_SOURCES.map((s) => [s.id, !s.key || (typeof saved[s.id] === 'boolean' ? saved[s.id] : DEFAULT_IMAGES[s.id])])) as ImageSources;
}

export function mergeImages(raw: unknown, input: unknown): ImageSources {
  const i = fields<Record<string, unknown>>(input);
  const next = readImages(raw);
  for (const s of IMAGE_SOURCES) if (s.key && typeof i[s.id] === 'boolean') next[s.id] = i[s.id] as boolean;
  return next;
}

/* ───── Social-media scraper ───── */

// The one chosen; before any choice, the first with a key (hasKey), else Apify.
export function readSocial(raw: unknown, hasKey: (name: string) => boolean): SocialSourceId {
  const saved = fields<{source?: string}>(raw).source;
  const known = SOCIAL_SOURCES.find((s) => s.id === saved);
  return (known ?? SOCIAL_SOURCES.find((s) => hasKey(s.key)) ?? SOCIAL_SOURCES[0]).id;
}

// The document for a choice.
export function socialDoc(id: unknown): {source: SocialSourceId} {
  const s = SOCIAL_SOURCES.find((x) => x.id === id);
  if (!s) throw bad('fuente desconocida');
  return {source: s.id};
}
