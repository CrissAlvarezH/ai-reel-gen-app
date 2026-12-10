// A stand-in for the cloud's sync API (docs/studio-cloud.md §7), for server/sync.test.ts and to try the card by hand.
// It arbitrates a commit the way the real one does (cases A to D) and keeps blobs in memory behind fake presigned URLs.
import {createHash, randomUUID} from 'node:crypto';
import http from 'node:http';

export type FakeEntry = {path: string; rev: number; sha256: string | null; size: number; mtime: number; deleted: boolean; storage: 'doc' | 'blob'; content?: string};
export type FakeConflict = {id: string; path: string; status: string; winnerDevice: string; winnerMtime: number; loserDevice: string; loserMtime: number; loserDeleted: boolean; loserStorage: 'doc' | 'blob'; loserSha256: string | null; loserContent?: string; createdAt: string};
export type FakeProject = {id: string; slug: string; name: string; localCreated: number | null; kind: 'channel' | 'shared'; rev: number; entries: Map<string, FakeEntry>; primaryDeviceId: string | null; conflicts: FakeConflict[]; deleted?: boolean; origin?: 'app' | 'web'};

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const DOCS = /^(config\/(profile|voice|audience|images|social|account|chat|checks)\.json|ideas\.json|automations\.json|fact-audit\.json|sources\/(sources|items)\.json)$/;

export function fakeCloud() {
  const projects = new Map<string, FakeProject>();
  const blobs = new Map<string, Buffer>();
  const puts = new Map<string, number>();
  let commitsDone = 0;
  const log: {method: string; url: string; body: Record<string, unknown> | null; auth?: string}[] = [];
  const ctl = {
    down: false,
    quotaFull: false,
    fetchLimit: 3_000_000,
    // Overrides, for a cloud that misbehaves.
    corrupt: new Set<string>(),
    extraEntries: [] as FakeEntry[],
    putHeaders: [] as Record<string, unknown>[],
    putStatus: 0, // answer every PUT with this, when it isn't 0
    onPut: null as ((sha: string, nth: number) => number | 'cut') | null, // per PUT: a status to answer, 0 for none, 'cut' to drop the connection
    apiStatus: 0, // answer prepare and commit with this, when it isn't 0
    commitReject: new Map<string, string>(), // path -> why the commit turns it down
    downAfterCommits: 0, // the network goes when this many commits have been answered
    userName: null as string | null,
    onFetch: null as (() => void) | null,
    jobs: [] as {id: string; projectId: string; type: string; params: Record<string, unknown>; ownerId?: number}[], // what claim hands out, in order
    keys: {} as Record<string, Record<string, string>>, // the central motor's: each job's owner's keys, by job id
    credentials: {} as Record<string, unknown>, // and each job's Claude credential, by job id
  };

  const addProject = (id: string, slug: string, name: string, kind: FakeProject['kind'] = 'channel') => {
    const p: FakeProject = {id, slug, name, localCreated: 1000, kind, rev: 0, entries: new Map(), primaryDeviceId: null, conflicts: []};
    projects.set(id, p);
    return p;
  };
  const view = (p: FakeProject) => ({id: p.id, slug: p.slug, name: p.name, localCreated: p.localCreated, instagram: null, instagramSetAt: null, createdAt: '2026-01-01', updatedAt: '2026-01-01', sync: stateOf(p), origin: p.origin ?? 'app'});
  function stateOf(p: FakeProject) {
    const live = [...p.entries.values()].filter((e) => !e.deleted);
    const docBytes = live.filter((e) => e.storage === 'doc').reduce((n, e) => n + e.size, 0);
    const fileBytes = live.filter((e) => e.storage === 'blob').reduce((n, e) => n + e.size, 0);
    return {rev: p.rev, bytes: docBytes + fileBytes, docBytes, fileBytes, docs: live.filter((e) => e.storage === 'doc').length, files: live.filter((e) => e.storage === 'blob').length, groups: {}, quota: {projectBytes: 2147483648, accountBytes: 5368709120, accountUsedBytes: docBytes + fileBytes}, lastSyncedAt: null, lastSyncedDevice: null, primaryDeviceId: p.primaryDeviceId, openConflicts: p.conflicts.filter((c) => c.status === 'open').length};
  }

  let base = '';
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const url = new URL(req.url!, 'http://x');
      const method = req.method!;
      const send = (status: number, v: unknown) => (res.writeHead(status, {'content-type': 'application/json'}), res.end(JSON.stringify(v)));
      if (ctl.down) return req.socket.destroy();

      const blob = /^\/s3\/([0-9a-f]{64})$/.exec(url.pathname);
      if (blob) {
        if (method === 'PUT') {
          ctl.putHeaders.push({...req.headers});
          const nth = puts.get(blob[1]) ?? 0;
          puts.set(blob[1], nth + 1);
          const planned = ctl.onPut?.(blob[1], nth) ?? 0;
          if (planned === 'cut') return req.socket.destroy();
          if (planned) return send(planned, {error: 'storage'});
          if (ctl.putStatus) return send(ctl.putStatus, {error: 'storage'});
          if (sha(raw) !== blob[1]) return send(400, {error: 'hash'});
          blobs.set(blob[1], raw);
          return send(200, {});
        }
        const b = blobs.get(blob[1]);
        if (!b) return send(404, {error: 'no'});
        res.writeHead(200);
        return res.end(ctl.corrupt.has(blob[1]) ? Buffer.from('otra cosa') : b);
      }

      const body = raw.length ? JSON.parse(raw.toString('utf8')) : null;
      log.push({method, url: url.pathname + url.search, body, auth: req.headers.authorization});
      if (url.pathname === '/api/studio/auth/verify') return send(200, {token: 'tok', user: {id: 42, email: body.email, name: null}});
      if (url.pathname === '/api/studio/me') {
        if (method === 'PATCH') {
          ctl.userName = body.name;
          return send(200, {user: {id: 42, email: 'yo@x.co', name: ctl.userName}});
        }
        return send(200, {user: {id: 42, email: 'yo@x.co', name: ctl.userName}, metaApp: true, accounts: [], panelUrl: 'http://x/panel'});
      }
      if (url.pathname === '/api/studio/shared-project') {
        const found = [...projects.values()].find((p) => p.kind === 'shared') ?? addProject(randomUUID(), 'shared', 'shared', 'shared');
        return send(200, {project: view(found)});
      }
      if (url.pathname === '/api/studio/heartbeat') return send(200, {ok: true, every: 30_000});
      if (url.pathname === '/api/motor/jobs/claim') return send(200, {job: ctl.jobs.shift() ?? null});
      const keysOf = /^\/api\/motor\/jobs\/([^/]+)\/keys$/.exec(url.pathname);
      if (keysOf) return ctl.keys[keysOf[1]] ? send(200, {keys: ctl.keys[keysOf[1]], ...(ctl.credentials[keysOf[1]] ? {credential: ctl.credentials[keysOf[1]]} : {})}) : send(404, {error: 'Trabajo no encontrado'});
      if (url.pathname === '/api/motor/schedule') return send(200, {queued: 0});
      if (url.pathname === '/api/motor/usage') return send(200, {ok: true, recorded: (body?.events as unknown[] | undefined)?.length ?? 0});
      if (/^\/api\/motor\/jobs\/[^/]+\/(finish|progress)$/.test(url.pathname)) return send(200, url.pathname.endsWith('progress') ? {cancel: false} : {ok: true});
      if (url.pathname === '/api/motor/automation-runs' || url.pathname === '/api/motor/library') return send(200, {ok: true});
      if (url.pathname === '/api/studio/projects') return send(200, {projects: [...projects.values()].filter((p) => p.kind === 'channel' && !p.deleted).map(view)});
      const m = /^\/api\/studio\/projects\/([^/]+)(\/sync\/(.+))?$/.exec(url.pathname);
      if (!m) return send(404, {error: 'no'});
      const p = projects.get(m[1]) ?? (method === 'PUT' ? addProject(m[1], body.slug, body.name) : undefined);
      if (!p) return send(404, {error: 'Proyecto no encontrado'});
      if (p.deleted) return send(410, {error: 'eliminado'});
      if (!m[2]) {
        if (method === 'PATCH' && 'primaryDeviceId' in body) p.primaryDeviceId = body.primaryDeviceId;
        return send(200, {project: view(p)});
      }
      const action = m[3];
      if (action === 'state') return send(200, stateOf(p));
      if (action === 'changes') {
        const since = Number(url.searchParams.get('since'));
        const limit = Number(url.searchParams.get('limit') ?? 1000);
        const cursor = url.searchParams.get('cursor');
        const all = [...[...p.entries.values()].filter((e) => e.rev > since), ...ctl.extraEntries].sort((a, b) => a.path.localeCompare(b.path)).filter((e) => !cursor || e.path > cursor);
        const page = all.slice(0, limit);
        return send(200, {rev: p.rev, entries: page.map(({content: _c, ...e}) => e), next: all.length > limit ? page.at(-1)!.path : null});
      }
      if (action === 'fetch') {
        ctl.onFetch?.();
        const items: unknown[] = [];
        const omitted: string[] = [];
        let used = 0;
        for (const path of body.paths as string[]) {
          const e = p.entries.get(path) ?? ctl.extraEntries.find((x) => x.path === path);
          if (!e || e.deleted) continue;
          const cost = e.storage === 'doc' ? Buffer.byteLength(e.content!) : 300;
          if (used + cost > ctl.fetchLimit && items.length) {
            omitted.push(path);
            continue;
          }
          used += cost;
          items.push(e.storage === 'doc' ? {path, rev: e.rev, sha256: e.sha256, content: ctl.corrupt.has(e.sha256!) ? '{"manipulado":true}' : e.content} : {path, rev: e.rev, sha256: e.sha256, url: `${base}/s3/${e.sha256}`});
        }
        return send(200, {items, omitted});
      }
      if ((action === 'prepare' || action === 'commit') && ctl.apiStatus) return send(ctl.apiStatus, {});
      if (action === 'prepare') {
        if (ctl.quotaFull) return send(413, {error: 'Superaste tu espacio'});
        const uploads: unknown[] = [];
        const present: string[] = [];
        // Like the real one: an upload nobody committed yet doesn't count as being there.
        const committed = new Set([...p.entries.values()].map((e) => e.sha256));
        for (const f of body.files as {sha256: string}[]) {
          if (committed.has(f.sha256)) present.push(f.sha256);
          else uploads.push({sha256: f.sha256, url: `${base}/s3/${f.sha256}?X-Amz-Signature=SECRETO`, method: 'PUT', headers: {'Content-Type': 'application/octet-stream'}});
        }
        return send(200, {uploads, present, rejected: []});
      }
      if (action === 'commit') {
        const results: unknown[] = [];
        p.rev++;
        for (const c of body.changes as {path: string; baseRev: number; sha256?: string; size?: number; mtime: number; content?: string; deleted?: boolean}[]) {
          const refusal = ctl.commitReject.get(c.path);
          if (refusal) {
            results.push({path: c.path, status: 'rejected', error: refusal});
            continue;
          }
          const cur = p.entries.get(c.path);
          const deleted = !!c.deleted;
          const next = (): FakeEntry => ({path: c.path, rev: p.rev, sha256: deleted ? null : c.sha256!, size: deleted ? 0 : c.size!, mtime: c.mtime, deleted, storage: DOCS.test(c.path) ? 'doc' : 'blob', content: c.content});
          if (cur && cur.sha256 === (deleted ? null : c.sha256) && cur.deleted === deleted) {
            results.push({path: c.path, status: 'same', rev: cur.rev});
            continue;
          }
          if (!cur || cur.rev === c.baseRev) {
            p.entries.set(c.path, next());
            results.push({path: c.path, status: 'applied', rev: p.rev});
            continue;
          }
          const incomingWins = c.mtime > cur.mtime || (c.mtime === cur.mtime && (c.sha256 ?? '') > (cur.sha256 ?? ''));
          const id = randomUUID();
          const conflict = (l: {device: string; mtime: number; deleted: boolean; storage: 'doc' | 'blob'; sha: string | null; content?: string}, w: {device: string; mtime: number}): FakeConflict => ({id, path: c.path, status: 'open', winnerDevice: w.device, winnerMtime: w.mtime, loserDevice: l.device, loserMtime: l.mtime, loserDeleted: l.deleted, loserStorage: l.storage, loserSha256: l.sha, loserContent: l.content, createdAt: new Date().toISOString()});
          if (incomingWins) {
            p.conflicts.push(conflict({device: 'otro', mtime: cur.mtime, deleted: cur.deleted, storage: cur.storage, sha: cur.sha256, content: cur.content}, {device: 'este', mtime: c.mtime}));
            p.entries.set(c.path, next());
            results.push({path: c.path, status: 'won', rev: p.rev, conflictId: id});
          } else {
            p.conflicts.push(conflict({device: 'este', mtime: c.mtime, deleted, storage: cur.storage, sha: c.sha256 ?? null, content: c.content}, {device: 'otro', mtime: cur.mtime}));
            results.push({path: c.path, status: 'lost', rev: cur.rev, conflictId: id});
          }
        }
        if (ctl.downAfterCommits && ++commitsDone >= ctl.downAfterCommits) {
          ctl.down = true;
          commitsDone = 0;
        }
        return send(200, {rev: p.rev, results});
      }
      if (action === 'conflicts') return send(200, {conflicts: p.conflicts.filter((c) => c.status === 'open')});
      const content = /^conflicts\/([^/]+)\/content$/.exec(action);
      if (content) {
        const c = p.conflicts.find((x) => x.id === content[1]);
        if (!c) return send(404, {error: 'no'});
        return send(200, c.loserStorage === 'doc' ? {content: c.loserContent} : {url: `${base}/s3/${c.loserSha256}`});
      }
      const dismiss = /^conflicts\/([^/]+)\/dismiss$/.exec(action);
      if (dismiss) {
        const c = p.conflicts.find((x) => x.id === dismiss[1]);
        if (c) c.status = 'dismissed';
        return send(200, {ok: true});
      }
      return send(404, {error: 'no'});
    });
  });
  return {
    server,
    projects,
    blobs,
    log,
    ctl,
    addProject,
    resetPuts: () => puts.clear(),
    listen: () =>
      new Promise<string>((resolve) =>
        server.listen(0, '127.0.0.1', () => {
          base = `http://127.0.0.1:${(server.address() as {port: number}).port}`;
          resolve(base);
        }),
      ),
    close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}
