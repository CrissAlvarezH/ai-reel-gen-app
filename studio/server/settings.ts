// API keys, "local" mode: entered in the UI and kept in the workspace's .env (gitignored, 0600), where the
// tools already read them. Which keys there are and how each is checked: shared/docs/keys.ts (the account's web uses
// the same). Keys never go back to the browser: only whether each is set, its last 4
// characters, and what the service said when it was checked.
import fs from 'node:fs';
import {httpError} from './reels.ts';
import {keyOf} from './isolation.ts';
import {CENTRAL, ENV} from './workspace.ts';
import type {KeyStatus, Settings} from '../shared/types.ts';
import {KEYS, checkKey, keyValueProblem} from '../shared/docs/keys.ts';


export {KEYS};

function readEnv(): string {
  try {
    return fs.readFileSync(ENV, 'utf8');
  } catch {
    return '';
  }
}

// The central motor has no keys of its own: only those of the job being worked on (isolation.ts), its owner's, and for
// the scraper the service's when they have none (used here, in this process).
export function getKey(name: string): string | null {
  if (CENTRAL) return keyOf(name)?.value ?? null;
  const m = readEnv().match(new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([^"'\\n]*)["']?\\s*$`, 'm'));
  return m?.[1].trim() || null;
}

// Replace or append NAME=value, leaving every other line as it was. Empty value removes the line.
function writeKey(name: string, value: string) {
  if (CENTRAL) throw httpError(409, 'el motor central no guarda claves: cada usuario las pone en su cuenta');
  const lines = readEnv()
    .split('\n')
    .filter((l, i, a) => !(i === a.length - 1 && l === ''));
  const re = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const i = lines.findIndex((l) => re.test(l));
  if (value) {
    if (i >= 0) lines[i] = `${name}=${value}`;
    else lines.push(`${name}=${value}`);
  } else if (i >= 0) lines.splice(i, 1);
  fs.writeFileSync(ENV, lines.join('\n') + '\n', {mode: 0o600});
  fs.chmodSync(ENV, 0o600);
}

// Result of the last check per key, so the page can show it without calling the service again.
const checked = new Map<string, NonNullable<KeyStatus['check']>>();

export function status(): Settings {
  return {
    mode: 'local',
    keys: Object.entries(KEYS).map(([name, k]) => {
      const v = getKey(name);
      return {name, label: k.label, set: !!v, last4: v ? v.slice(-4) : null, check: v ? (checked.get(name) ?? null) : null};
    }),
  };
}

export async function verify(name: string): Promise<Settings> {
  const k = KEYS[name];
  if (!k) throw httpError(400, 'clave desconocida');
  const v = getKey(name);
  if (!v) throw httpError(400, `${k.label}: no hay clave guardada`);
  checked.set(name, await checkKey(name, v));
  return status();
}

export async function setKey(name: string, value: unknown): Promise<Settings> {
  if (!KEYS[name]) throw httpError(400, 'clave desconocida');
  const v = typeof value === 'string' ? value.trim() : '';
  const problem = keyValueProblem(v);
  if (problem) throw httpError(400, problem);
  writeKey(name, v);
  checked.delete(name);
  return v ? verify(name) : status();
}
