// The Biblioteca on the web (the cloud's docs/web-y-motor.md, phase 4): each linked project's videos as this computer's
// Biblioteca lists them (reels.ts summary), since most of what a card says (its progress, versions, voice, cover) is
// about files that stay here. It goes up whole when it changes, and again a while later in case the account lost it
// (or this computer became the project's: the account keeps only its computer's).
import {createHash} from 'node:crypto';
import * as cloud from './cloud.ts';
import {listSlugs, summary} from './reels.ts';
import {withProject} from './workspace.ts';
import type {ReelSummary} from '../shared/types.ts';

export const LIBRARY_REPORT = {every: 15_000, again: 10 * 60_000};
export const io = {send: cloud.reportLibrary, linked: cloud.linkedHere, now: () => Date.now()};
const sent = new Map<string, {hash: string; at: number}>(); // by the account's project id

// A video that can't be read (half-made, a broken file) is left out rather than leaving the whole list out.
export const libraryOf = (project: string): ReelSummary[] =>
  withProject(project, () =>
    listSlugs()
      .flatMap((slug) => {
        try {
          return [summary(slug)];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.updated - a.updated),
  );

export async function reportLibrary(project: string, cloudId: string, force = false) {
  const reels = libraryOf(project);
  const hash = createHash('sha256').update(JSON.stringify(reels)).digest('hex');
  const last = sent.get(cloudId);
  if (!force && last?.hash === hash && io.now() - last.at < LIBRARY_REPORT.again) return false;
  await io.send(cloudId, reels);
  sent.set(cloudId, {hash, at: io.now()});
  return true;
}

export async function reportLibraries() {
  for (const {project, cloudId} of io.linked()) {
    await reportLibrary(project, cloudId).catch((e) => {
      const x = e as {offline?: boolean; oldServer?: boolean; message?: string};
      if (!x.offline && !x.oldServer) console.warn('[biblioteca] no pude avisar a tu cuenta:', x.message);
    });
  }
}

// Right away, for one project (after deleting one of its videos from the web, the page reloads it at once).
export async function reportNow(project: string) {
  const l = io.linked().find((x) => x.project === project);
  if (l) await reportLibrary(project, l.cloudId, true).catch(() => {});
}
