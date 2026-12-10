// The Biblioteca on the web (the cloud's docs/web-y-motor.md, phase 4): each linked project's videos as this computer's
// Biblioteca lists them (reels.ts summary), and each one's page (its detail and its two reviews), since most of what
// they say (progress, versions, voice, boards) is about files that stay here. The list goes up whole when it changes,
// a page when what it reads changed (a few stats tell, so a round costs little), and everything again a while later in
// case the account lost it (or this computer became the project's: the account keeps only its computer's).
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as carousel from './carousel.ts';
import * as cloud from './cloud.ts';
import {listFormats} from './formats.ts';
import * as hookCheck from './hook-check.ts';
import {carouselDetail, detail, listSlugs, summary} from './reels.ts';
import * as scriptCheck from './script-check.ts';
import {VIDEOS, withProject} from './workspace.ts';
import type {LibraryExtras, ReelPage, ReelSummary} from '../shared/types.ts';

export const LIBRARY_REPORT = {every: 15_000, again: 10 * 60_000};
export const io = {send: cloud.reportLibrary, sendPage: cloud.reportReelPage, linked: cloud.linkedHere, now: () => Date.now()};
const sent = new Map<string, {hash: string; at: number}>(); // the list, by the account's project id
const sentPages = new Map<string, {seen: string; hash: string; at: number}>(); // "<project id>/<slug>"

const hashOf = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const mtime = (p: string) => {
  try {
    return Math.round(fs.statSync(p).mtimeMs);
  } catch {
    return 0;
  }
};
// What a page reads, by its date: a change to any of these is a change to the page. A folder's date covers what is
// added to it or taken out of it (a render, a cutout, a slide's version).
const READS = ['', 'title.txt', 'style.txt', 'format.txt', 'kind.txt', 'voice.json', 'caption.md', 'CREDITS.md', 'automatizacion.json', 'publicaciones.json', 'audience-check.json', 'hook-check.json', 'carousel.json', 'audio', 'audio/vo.txt', 'audio/beats.json', 'src', 'src/words.json', 'src/format.json', 'src/slides', 'public', 'public/cut', 'out', 'footage'];
function seenOf(slug: string) {
  const dir = path.join(VIDEOS, slug);
  let slides = 0;
  try {
    for (const n of fs.readdirSync(path.join(dir, 'src/slides'))) slides = Math.max(slides, mtime(path.join(dir, 'src/slides', n)));
  } catch {
    /* a video: no slides */
  }
  return `${READS.map((r) => mtime(path.join(dir, r))).join(',')},${slides}|${carousel.rendering(slug)}|${carousel.renderError(slug)}`;
}

export const pageOf = (slug: string): ReelPage =>
  carousel.isCarousel(slug) ? {reel: carouselDetail(slug), checks: null} : {reel: detail(slug), checks: {audience: scriptCheck.state(slug), hook: hookCheck.state(slug)}};

// A video that can't be read (half-made, a broken file) is left out rather than leaving the whole list out.
const safe = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};
// What one round sends for a project, read in one go: the list, what the web's pages around it need (the models a
// review can run on, the formats), and the pages whose files changed (or that went up long ago).
function snapshot(project: string, cloudId: string, now: number) {
  return withProject(project, () => {
    const slugs = listSlugs();
    const reels = slugs.flatMap((slug) => safe(() => summary(slug)) ?? []).sort((a, b) => b.updated - a.updated);
    const extras: LibraryExtras = {checkModels: scriptCheck.models(), formats: listFormats()};
    const pages = slugs.flatMap((slug) => {
      const key = `${cloudId}/${slug}`;
      const seen = seenOf(slug) + JSON.stringify(safe(() => (carousel.isCarousel(slug) ? null : [scriptCheck.state(slug), hookCheck.state(slug)])));
      const last = sentPages.get(key);
      if (last?.seen === seen && now - last.at < LIBRARY_REPORT.again) return [];
      const page = safe(() => pageOf(slug));
      return page ? [{slug, key, seen, page}] : [];
    });
    for (const key of sentPages.keys()) if (key.startsWith(`${cloudId}/`) && !slugs.includes(key.slice(cloudId.length + 1))) sentPages.delete(key);
    return {reels, extras, pages};
  });
}

// force: the list goes up even if it didn't change. Pages first: the list may name a video whose page is new.
export async function reportLibrary(project: string, cloudId: string, force = false) {
  const now = io.now();
  const {reels, extras, pages} = snapshot(project, cloudId, now);
  for (const p of pages) {
    const hash = hashOf(p.page);
    if (sentPages.get(p.key)?.hash !== hash || now - (sentPages.get(p.key)?.at ?? 0) >= LIBRARY_REPORT.again) await io.sendPage(cloudId, p.slug, p.page);
    sentPages.set(p.key, {seen: p.seen, hash, at: now});
  }
  const hash = hashOf([reels, extras]);
  const last = sent.get(cloudId);
  if (!force && last?.hash === hash && now - last.at < LIBRARY_REPORT.again) return false;
  await io.send(cloudId, reels, extras);
  sent.set(cloudId, {hash, at: now});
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

// Right away, for one project (after a change from the web, whose page reads it as soon as the job ends).
export async function reportNow(project: string) {
  const l = io.linked().find((x) => x.project === project);
  if (l) await reportLibrary(project, l.cloudId, true).catch(() => {});
}
