// The motor's jobs (the cloud's docs/web-y-motor.md §6): what the web asks this computer to do. It takes them from the
// account one at a time as they come (claim waits there while there's nothing), checks each again with the same
// rules the account used (shared/docs/jobs.ts), runs it in the project of this computer linked to that one of the
// account, and says how it ended. A job of a project that isn't here, of an unknown type or with bad parameters fails
// with the reason; nothing outside that closed list can be asked for.
import * as account from './account.ts';
import * as automations from './automations.ts';
import * as cloud from './cloud.ts';
import * as insp from './inspiration.ts';
import {ROOT, withProject} from './workspace.ts';
import {cleanJob, type ClaimedJob, type JobType} from '../shared/docs/jobs.ts';

type Handler = (project: string, params: Record<string, unknown>) => unknown;

const HANDLERS: Record<JobType, Handler> = {
  'automation.run': (project, p) => ({run: automations.runIn(project, p.automation as string)}),
  'automation.stop': (_project, p) => (automations.stop(p.run as string), {ok: true}),
  // What a download would cost: read in that project (its scraper, the reels it has) before their first await.
  'account.estimate': (project, p) => withProject(project, () => account.estimate(p.limit)),
  'account.refreshCost': (project) => withProject(project, () => account.refreshCost()),
  'inspiration.estimate': (project, p) => withProject(project, () => insp.estimate(p.input, p.limit as number, p.kind as insp.AddKind)),
};

export const timing = {idle: 10_000, retry: 15_000};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

export async function runJob(job: ClaimedJob) {
  let status: 'done' | 'error' = 'done';
  let result: unknown = null;
  try {
    const {type, params} = cleanJob(job.type, job.params);
    const project = cloud.localProjectOf(job.projectId);
    if (!project) throw Object.assign(new Error('ese proyecto no está en este equipo: sincronízalo en él primero'), {status: 404});
    result = (await HANDLERS[type](project, params)) ?? null;
  } catch (e) {
    status = 'error';
    const err = e as Error & {status?: number};
    result = {error: err.message, status: err.status && err.status < 500 ? err.status : 500};
    if (!err.status || err.status >= 500) console.error(`[trabajo] ${job.type}:`, e);
  }
  await cloud.motorApi.finish(job.id, status, result).catch((e) => console.warn(`[trabajo] no pude avisar cómo terminó ${job.type}:`, (e as Error).message));
}

// The loop, while the studio runs. Signed out or with no workspace it waits; an account server without jobs stops it.
let started = false;
export function startJobs() {
  if (started) return;
  started = true;
  void (async () => {
    for (;;) {
      if (!ROOT || !cloud.signedIn()) {
        await sleep(timing.idle);
        continue;
      }
      try {
        const {job} = await cloud.motorApi.claim();
        if (job) void runJob(job); // the next one can come while this one runs
      } catch (e) {
        if ((e as {oldServer?: boolean}).oldServer) return;
        await sleep(timing.retry);
      }
    }
  })();
}
