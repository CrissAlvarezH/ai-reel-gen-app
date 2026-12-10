// The creator's profile and voice, set in Ajustes and read by the agent's prompts and the tools. Per project
// (projects/<id>/, workspace.ts):
//   config/profile.json: who makes the videos, in what language, for which platform and audience, caption rules,
//                        and the style new videos start in.
//   config/voice.json:   the narration voice (ElevenLabs id, model, settings) and its measured pace.
//   videos/<slug>/voice.json: optional, a video narrated with another voice (merged over the project's).
//   config/images.json:  enabled image API integrations (web search is always available).
//   config/social.json:  where Inspiración and Mi cuenta download reels from (Apify or ScrapeCreators).
//   config/chat.json:    the model and effort last chosen in a conversation, per agent.
//   config/checks.json:  the model each script review (Alineación con tu audiencia, Fuerza del gancho) runs on, per agent.
//   config/chrome.json:  whether this project's agent may use Chrome. On unless it was turned off here.
// A project without its own images.json or social.json follows the workspace's config/ (where they were before
// they were per project) until it's changed there.
// tools/tts.py reads the same files. Only imports workspace.ts, platform.ts and scaffold.ts (the other server modules import this one).
import fs from 'node:fs';
import path from 'node:path';
import {type Format, type ImageSources, type Profile, type SocialSourceId, type Voice, type VoiceRef} from '../shared/types.ts';

import {CONFIG, GLOBAL_CONFIG, STYLES, VIDEOS, appConfig} from './workspace.ts';
import {readJson, writeJson} from './platform.ts';
import {DEFAULT_PROFILE, mergeProfile, readProfile} from '../shared/docs/profile.ts';
import {DEFAULT_VOICE, mergeImages, mergeVoice, readImages, readSocial, readVoice, socialDoc} from '../shared/docs/settings.ts';

const PROFILE = () => path.join(CONFIG, 'profile.json');
const VOICE = () => path.join(CONFIG, 'voice.json');
const IMAGES = () => path.join(CONFIG, 'images.json');
const SOCIAL = () => path.join(CONFIG, 'social.json');
const CHAT = () => path.join(CONFIG, 'chat.json');
const CHECKS = () => path.join(CONFIG, 'checks.json');
const CHROME = () => path.join(CONFIG, 'chrome.json');
const orWorkspace = (file: string) => (fs.existsSync(file) ? file : path.join(GLOBAL_CONFIG, path.basename(file)));
const videoVoiceFile = (slug: string) => path.join(VIDEOS, slug, 'voice.json');

export {DEFAULT_PROFILE};

export {DEFAULT_VOICE};

// A settings file's fields ({} when missing or not an object).
function readFields<T>(p: string): Partial<T> {
  const v = readJson<Partial<T>>(p);
  return v && typeof v === 'object' ? v : {};
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

/* ───── Profile ───── */

// The profile's rules are in shared/docs/profile.ts (the account's web uses the same ones); this is the file around them.
export const getProfile = (): Profile => readProfile(readJson(PROFILE()));

export function setProfile(input: unknown): Profile {
  const next = mergeProfile(readJson(PROFILE()), input, (id) => fs.existsSync(path.join(STYLES, id, 'style.json')));
  writeJson(PROFILE(), next);
  return next;
}

// The format a new video starts with (written to its src/format.json).
export const newVideoFormat = () => getProfile().format;
export const formatText = (f: Format) => `${f.width}×${f.height}, ${f.fps} fps, ${f.lufs} LUFS`;

// How the agent's prompts name the creator.
export const authorName = () => getProfile().name || 'El autor';

/* ───── Voice ───── */

// The rules of voice.json, images.json and social.json are in shared/docs/settings.ts (the account's web uses the same
// ones); this is the files around them.
export const getVoice = (): Voice => readVoice(readJson(VOICE()));

export function setVoice(input: unknown): Voice {
  const next = mergeVoice(readJson(VOICE()), input);
  writeJson(VOICE(), next);
  return next;
}

// A video's voice: the global one, with the video's own voice.json (if any) over it. Whether voice is
// generated at all is only set globally.
export function videoVoice(slug: string): Voice & {own: boolean} {
  const global = getVoice();
  const own = readFields<Voice>(videoVoiceFile(slug));
  return {...global, ...own, enabled: global.enabled, own: !!own.voiceId};
}
export function voiceRef(slug: string): VoiceRef | null {
  const v = videoVoice(slug);
  return v.voiceId ? {id: v.voiceId, name: v.voiceName ?? v.voiceId, own: v.own} : null;
}

// Narrate one video with another voice (id + name), or go back to the global one (null).
export function setVideoVoice(slug: string, voice: {voiceId: string; voiceName: string} | null) {
  const f = videoVoiceFile(slug);
  if (!voice) fs.rmSync(f, {force: true});
  else writeJson(f, {voiceId: str(voice.voiceId, 80), voiceName: str(voice.voiceName, 120)});
  return voiceRef(slug);
}

/* ───── Image sources ───── */

export const getImageSources = (): ImageSources => readImages(readJson(orWorkspace(IMAGES())));

export function setImageSources(input: unknown): ImageSources {
  const next = mergeImages(readJson(orWorkspace(IMAGES())), input);
  writeJson(IMAGES(), next);
  return next;
}

/* ───── The model and effort last chosen ───── */

// New conversations start with it. A project that hasn't chosen yet follows the app's old, machine-wide choice.
type ChatChoice = {model: string; effort: string};
export const lastChatChoice = (agent: string): ChatChoice | undefined => readFields<Record<string, ChatChoice>>(CHAT())[agent] ?? appConfig().chat?.[agent];
export const setLastChatChoice = (agent: string, choice: ChatChoice) => writeJson(CHAT(), {...readFields<Record<string, ChatChoice>>(CHAT()), [agent]: choice});
// '' (or nothing saved): the review's default. Model ids belong to an agent, so each agent keeps its own.
export const checkModel = (agent: string, check: string): string => {
  const m = readFields<Record<string, Record<string, unknown>>>(CHECKS())[agent]?.[check];
  return typeof m === 'string' ? m : '';
};
export function setCheckModel(agent: string, check: string, model: string) {
  const all = readFields<Record<string, Record<string, string>>>(CHECKS());
  writeJson(CHECKS(), {...all, [agent]: {...all[agent], [check]: model}});
}

/* ───── Chrome ───── */

export const getChromeAccess = () => readFields<{enabled?: unknown}>(CHROME()).enabled !== false;

export function setChromeAccess(enabled: unknown): boolean {
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('valor no válido'), {status: 400});
  writeJson(CHROME(), {enabled});
  return enabled;
}

/* ───── Social-media scraper ───── */

// The one chosen; before any choice, the first with a key (hasKey: settings.getKey, passed in so this module
// doesn't import settings.ts), else Apify.
export const getSocialSource = (hasKey: (name: string) => boolean): SocialSourceId => readSocial(readJson(orWorkspace(SOCIAL())), hasKey);

export function setSocialSource(id: unknown): SocialSourceId {
  const doc = socialDoc(id);
  writeJson(SOCIAL(), doc);
  return doc.source;
}
