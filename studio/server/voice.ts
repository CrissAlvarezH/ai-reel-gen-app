// The narration voice in ElevenLabs, with this workspace's key. The calls are in shared/docs/elevenlabs.ts (the
// account's web uses the same ones with the account's key).
import * as eleven from '../shared/docs/elevenlabs.ts';
import {getKey} from './settings.ts';
import {getVoice} from './config.ts';
import type {Voice} from '../shared/types.ts';

const key = () => getKey('ELEVENLABS_API_KEY');

export const voices = () => eleven.voices(key());
export const models = () => eleven.models(key());
export const sample = (text: unknown, settings: Partial<Voice> | undefined) => eleven.sample(key(), getVoice(), text, settings);
