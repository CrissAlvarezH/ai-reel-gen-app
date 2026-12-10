// A message from the web's chat (the cloud's docs/motor-central.md §10, chat): a chat.turn job. The motor runs the
// whole turn in the conversation the web named, as the app does when he writes in it (server/chat.ts), and the job
// lasts as long as the turn: meanwhile it reports what the agent is saying, the tools it used and the turn's items
// (ChatTurnReport, shared/docs/chats.ts), which the web shows until the conversation's file comes with them through the
// sync. Stopping the job stops the turn. With `create` (Nuevo reel on the web) the video or carousel is made first, as
// the app's Nuevo reel does, and the turn goes in its conversation; the web follows it there.
import {fitReport, GENERAL} from '../shared/docs/chats.ts';
import type {ChatTurnReport, UiContext} from '../shared/types.ts';
import type {ClaimedJob} from '../shared/docs/jobs.ts';
import * as chat from './chat.ts';
import {startPublication} from './create.ts';
import * as library from './library-report.ts';
import {listSlugs} from './reels.ts';
import {withProject} from './workspace.ts';

// Said to every turn from the web, on top of its conversation's instructions.
export const WEB_SYSTEM =
  'Te escribe desde Reel Studio en la web: lee tu respuesta cuando termina el turno (no ve la vista previa en vivo ni puede aprobar permisos ni responder diálogos). Trabaja sin pedir permisos y, cuando necesites su decisión, termina el turno con una pregunta clara.';

type Params = {key: string; chat: string; text: string; model?: string; effort?: string; context?: Record<string, unknown>; refs?: unknown; ideas?: unknown; audit?: string[]; create?: {kind: 'video' | 'carousel'; style?: string; format?: string; from?: string; brief?: string}};
// The job's result: how the turn ended, where the conversation is now, and its last report.
export type TurnEnd = {ok: boolean; stopped: boolean; key: string; moved?: string; text: string};
// How the job follows the turn: what it reports every few seconds, and what it does when the web asks to stop.
export type Following = {report: () => {text: string; data: unknown}; done: Promise<string | null>};
type Follow = (job: ClaimedJob, w: Following, stop: () => void) => Promise<unknown>;

export async function chatTurn(project: string, raw: Record<string, unknown>, job: ClaimedJob, follow: Follow): Promise<TurnEnd & {report: ChatTurnReport}> {
  const p = raw as Params;
  const turnId = `j${job.id}`;
  let key = p.key;
  let input: chat.SendInput = {text: p.text, context: p.context as UiContext | undefined, refs: p.refs, ideas: p.ideas, audit: p.audit};
  if (p.create) {
    const made = await startPublication(
      {kind: p.create.kind, text: p.text, brief: p.create.brief, context: p.context, style: p.create.style, videoFormat: p.create.format, from: p.create.from},
      (slug, ok, log) => {
        if (!ok) withProject(project, () => chat.note(slug, `npm install falló en videos/${slug}${log ? `\n${log.trim().split('\n').slice(-5).join('\n')}` : ''}`, true));
      },
      project,
    );
    key = made.slug;
    input = made.input;
    // The Biblioteca on the web gets it now, and its page, before the turn moves on.
    await library.reportNow(project).catch(() => {});
  }

  let end!: (r: TurnEnd) => void;
  const ended = new Promise<TurnEnd>((r) => (end = r));
  const from = withProject(project, () => {
    if (key !== GENERAL && !listSlugs().includes(key)) throw Object.assign(new Error('ese video ya no está en el proyecto'), {status: 404});
    const before = chat.ensureChat(key, p.chat);
    // His choice in the web's message box, kept on the conversation as the app's picker does (the plan bounds it).
    if (p.model !== undefined || p.effort !== undefined) chat.setOptions(key, p.chat, {model: p.model, effort: p.effort});
    chat.send(key, input, p.chat, {
      system: WEB_SYSTEM,
      turnId,
      onDone: (r) => end({ok: r.ok, stopped: r.stopped, key: r.video ?? key, ...(r.video ? {moved: r.video} : {}), text: r.text.slice(0, 2000)}),
    });
    return before;
  });

  // Where it is now: a general conversation goes on in the video it moved to when its turn ended.
  let done: TurnEnd | null = null;
  const report = (): ChatTurnReport => {
    const at = done?.key ?? key;
    const items = (() => {
      try {
        return withProject(project, () => chat.itemsOf(at, p.chat)).slice(from);
      } catch {
        return [];
      }
    })();
    const t = withProject(project, () => chat.turnOf(at, p.chat));
    return fitReport({key: at, chat: p.chat, started: t?.started ?? null, live: t?.live ?? '', tool: t?.tool ?? null, items, context: t?.context ?? null, ...(done?.moved ? {moved: done.moved} : {})});
  };
  await follow(
    job,
    {
      report: () => {
        const r = report();
        return {text: r.tool ? `trabajando · ${r.tool}` : 'trabajando', data: r};
      },
      done: ended.then((r) => {
        done = r;
        return null;
      }),
    },
    () => withProject(project, () => chat.stop(key, p.chat)),
  );
  const last = await ended;
  // Its last report: the whole turn as it ended, for the web until the conversation's file comes.
  return {...last, report: report()};
}
