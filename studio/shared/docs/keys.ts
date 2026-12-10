// The services' API keys the studio knows, and how each is checked against its service (what's left, its plan). The
// app's server/settings.ts keeps the values in the workspace's .env; the account's web keeps them in the account. A
// check never repeats the key in what it says.
import type {KeyStatus} from '../types.ts';

type KeyDef = {label: string; check: (key: string) => Promise<string>};

export const KEYS: Record<string, KeyDef> = {
  ELEVENLABS_API_KEY: {
    label: 'ElevenLabs',
    // GET /v1/user answers with the account's subscription when the key is good.
    check: async (key) => {
      const r = await fetch('https://api.elevenlabs.io/v1/user', {headers: {'xi-api-key': key}});
      if (!r.ok) throw new Error(r.status === 401 ? 'clave rechazada por ElevenLabs' : `ElevenLabs respondió ${r.status}`);
      const u = (await r.json()) as {subscription?: {tier?: string; character_limit?: number; character_count?: number}};
      const sub = u.subscription ?? {};
      const left = sub.character_limit != null ? sub.character_limit - (sub.character_count ?? 0) : null;
      return [sub.tier && `plan ${sub.tier}`, left != null && `${left.toLocaleString('es')} caracteres disponibles`].filter(Boolean).join(' · ') || 'válida';
    },
  },
  PEXELS_API_KEY: {
    label: 'Pexels',
    check: async (key) => {
      const r = await fetch('https://api.pexels.com/v1/search?query=paper&per_page=1', {headers: {Authorization: key}});
      if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'clave rechazada por Pexels' : `Pexels respondió ${r.status}`);
      const left = r.headers.get('x-ratelimit-remaining');
      return left ? `${Number(left).toLocaleString('es')} búsquedas disponibles este mes` : 'válida';
    },
  },
  PIXABAY_API_KEY: {
    label: 'Pixabay',
    // A bad key answers 400 "[ERROR 400] Invalid or missing API key".
    check: async (key) => {
      const r = await fetch(`https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=paper&per_page=3`);
      if (!r.ok) throw new Error(r.status === 400 || r.status === 401 ? 'clave rechazada por Pixabay' : `Pixabay respondió ${r.status}`);
      const left = r.headers.get('x-ratelimit-remaining');
      return left ? `válida · ${left} búsquedas disponibles este minuto` : 'válida';
    },
  },
  UNSPLASH_ACCESS_KEY: {
    label: 'Unsplash',
    check: async (key) => {
      const r = await fetch('https://api.unsplash.com/search/photos?query=paper&per_page=1', {headers: {Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1'}});
      if (!r.ok) throw new Error(r.status === 401 ? 'clave rechazada por Unsplash' : `Unsplash respondió ${r.status}`);
      const left = r.headers.get('x-ratelimit-remaining');
      return left ? `${left} peticiones disponibles esta hora` : 'válida';
    },
  },
  OPENAI_API_KEY: {
    label: 'OpenAI',
    check: async (key) => {
      const r = await fetch('https://api.openai.com/v1/models', {headers: {Authorization: `Bearer ${key}`}});
      if (!r.ok) throw new Error(r.status === 401 ? 'clave rechazada por OpenAI' : `OpenAI respondió ${r.status}`);
      const {data} = (await r.json()) as {data?: {id: string}[]};
      const img = data?.filter((m) => m.id.startsWith('gpt-image')).map((m) => m.id) ?? [];
      return img.length ? `modelos de imagen: ${img.join(', ')}` : 'válida, pero sin modelos gpt-image en esta cuenta';
    },
  },
  SCRAPECREATORS_API_KEY: {
    label: 'ScrapeCreators',
    // The balance call: free, and says what's left.
    check: async (key) => {
      const r = await fetch('https://api.scrapecreators.com/v1/account/credit-balance', {headers: {'x-api-key': key}});
      if (r.status === 401) throw new Error('clave rechazada por ScrapeCreators');
      if (!r.ok) throw new Error(`ScrapeCreators respondió ${r.status}`);
      const b = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const n = [b.creditCount, b.credits, b.credits_remaining, b.balance].find((v) => typeof v === 'number') as number | undefined;
      return n != null ? `${n.toLocaleString('es')} créditos disponibles` : 'válida';
    },
  },
  APIFY_TOKEN: {
    label: 'Apify',
    check: async (key) => {
      const r = await fetch('https://api.apify.com/v2/users/me', {headers: {Authorization: `Bearer ${key}`}});
      if (!r.ok) throw new Error(r.status === 401 ? 'token rechazado por Apify' : `Apify respondió ${r.status}`);
      const {data} = (await r.json()) as {data?: {username?: string; plan?: {id?: string}}};
      return [data?.username && `usuario ${data.username}`, data?.plan?.id && `plan ${data.plan.id}`].filter(Boolean).join(' · ') || 'válido';
    },
  },
};

// What the service said about a key, as the page shows it: a failed check is an answer too, not an error.
export async function checkKey(name: string, value: string): Promise<NonNullable<KeyStatus['check']>> {
  try {
    return {ok: true, info: await KEYS[name].check(value), at: Date.now()};
  } catch (e) {
    return {ok: false, info: (e as Error).message, at: Date.now()};
  }
}

// A value as it may be saved: no spaces or quotes (the .env and the services take it as it is).
export const keyValueProblem = (v: string) => (/[\s"'\n]/.test(v) ? 'la clave no puede tener espacios ni comillas' : null);
