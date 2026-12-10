// What the video and carousel pages change, the same from this computer's window (index.ts routes) and from the web
// (the motor's jobs): the style, the voice, a carousel's slides and rendering it. Each leaves a line in the video's
// conversation, so the agent sees it with the next message.
import * as carousel from './carousel.ts';
import * as chat from './chat.ts';
import * as config from './config.ts';
import {carouselStyle} from './styles.ts';
import {httpError, setStyle} from './reels.ts';

export function changeStyle(slug: string, style: unknown) {
  if (carousel.isCarousel(slug) && !carouselStyle(String(style ?? ''))) throw httpError(400, 'ese estilo no tiene versión para carruseles');
  const s = setStyle(slug, style);
  chat.note(slug, `Estilo cambiado a «${s.name}».`);
  return s;
}

export function changeVoice(slug: string, body: {voiceId?: unknown; voiceName?: unknown} | null | undefined) {
  const {voiceId, voiceName} = body ?? {};
  const v = config.setVideoVoice(slug, typeof voiceId === 'string' && voiceId ? {voiceId, voiceName: String(voiceName ?? voiceId)} : null);
  chat.note(slug, v?.own ? `Voz cambiada a «${v.name}» solo para este video.` : `Este video vuelve a usar la voz de Ajustes${v ? ` («${v.name}»)` : ''}.`);
  return v;
}

const slideList = (ids: {id: string; title: string}[]) => ids.map((s, i) => `${i + 1}. ${s.id}${s.title ? ` («${s.title}»)` : ''}`).join(', ');

export function reorderSlides(slug: string, order: unknown) {
  const slides = carousel.reorder(slug, order);
  chat.note(slug, `Reordenaste las láminas del borrador: ${slideList(slides)}.`);
}

export function addSlide(slug: string, body: {after?: unknown; duplicate?: unknown; title?: unknown}) {
  const dup = typeof body.duplicate === 'string';
  const {id, slides} = carousel.addSlide(slug, body);
  const n = slides.findIndex((s) => s.id === id) + 1;
  chat.note(slug, dup ? `Duplicaste la lámina «${body.duplicate}» como «${id}» (ahora la ${n}).` : `Añadiste la lámina «${id}» en la posición ${n}, con un dibujo provisional (src/slides/${id}.tsx).`);
  return id;
}

export function removeSlide(slug: string, id: string) {
  carousel.removeSlide(slug, id);
  chat.note(slug, `Quitaste la lámina «${id}» del borrador (su archivo src/slides/${id}.tsx sigue ahí).`);
}

// Renderizar: the next version from the draft as it is, without the agent (./render.sh). onEnd: when it ended.
export function renderCarousel(slug: string, note: unknown, onEnd: (r: {ok: boolean; version?: string; error?: string}) => void) {
  carousel.render(slug, typeof note === 'string' && note ? note.slice(0, 200) : 'desde Reel Studio', (r) => {
    chat.note(slug, r.ok ? `Renderizaste el borrador como la versión ${r.version} (out/${r.version}/).` : `Falló el render del carrusel:\n${r.error}`, !r.ok);
    onEnd(r);
  });
}
