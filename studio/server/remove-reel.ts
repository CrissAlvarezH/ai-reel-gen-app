// Deleting a video or carousel of the open project (Biblioteca's "Borrar", here and on the web, which asks his
// computer: the motor's reel.remove): its folder goes to the system's Trash, where he can still recover it; its
// conversations with the agent are deleted. Not while something is working on it.
import path from 'node:path';
import * as carousel from './carousel.ts';
import * as chat from './chat.ts';
import {installing} from './create.ts';
import * as db from './db.ts';
import {toTrash} from './platform.ts';
import {VIDEOS, httpError, listSlugs, validSlug} from './reels.ts';

export function removeReel(slug: string) {
  if (!validSlug(slug) || !listSlugs().includes(slug)) throw httpError(404, 'reel no encontrado');
  if (chat.running(slug)) throw httpError(409, 'El agente está trabajando en este video: detenlo antes de borrarlo.');
  if (installing(slug)) throw httpError(409, 'Aún se están instalando sus dependencias: inténtalo en un momento.');
  if (carousel.rendering(slug)) throw httpError(409, 'Se está renderizando una versión: inténtalo cuando termine.');
  try {
    toTrash(path.join(VIDEOS, slug));
  } catch (e) {
    throw httpError(500, `No pude mandarlo a la papelera: ${(e as Error).message.split('\n')[0]}`);
  }
  chat.remove(slug);
  db.sync(true);
}
