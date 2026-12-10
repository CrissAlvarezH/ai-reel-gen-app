// Deleting a video or carousel of the open project for good (Biblioteca's "Borrar", here and on the web, which asks
// his computer: the motor's reel.remove). Not while something is working on it.
import fs from 'node:fs';
import path from 'node:path';
import * as carousel from './carousel.ts';
import * as chat from './chat.ts';
import {installing} from './create.ts';
import * as db from './db.ts';
import {VIDEOS, httpError, listSlugs, validSlug} from './reels.ts';

export function removeReel(slug: string) {
  if (!validSlug(slug) || !listSlugs().includes(slug)) throw httpError(404, 'reel no encontrado');
  if (chat.running(slug)) throw httpError(409, 'El agente está trabajando en este video: detenlo antes de borrarlo.');
  if (installing(slug)) throw httpError(409, 'Aún se están instalando sus dependencias: inténtalo en un momento.');
  if (carousel.rendering(slug)) throw httpError(409, 'Se está renderizando una versión: inténtalo cuando termine.');
  fs.rmSync(path.join(VIDEOS, slug), {recursive: true, force: true, maxRetries: 3});
  chat.remove(slug);
  db.sync(true);
}
