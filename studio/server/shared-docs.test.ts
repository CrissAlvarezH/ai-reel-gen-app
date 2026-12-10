// The documents' rules in shared/docs/, which the account's web copies as they are: pure, the same answers here and
// there. The app's pages and tools reach them through server/ideas.ts, audience.ts and config.ts (other tests).
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import * as ideas from '../shared/docs/ideas.ts';
import {mergeAudience, readAudience} from '../shared/docs/audience.ts';
import {cleanFormat, mergeProfile, readProfile} from '../shared/docs/profile.ts';
import * as sources from '../shared/docs/sources.ts';
import * as automations from '../shared/docs/automations.ts';
import * as own from '../shared/docs/account.ts';
import * as audit from '../shared/docs/audit.ts';
import {cleanJob} from '../shared/docs/jobs.ts';
import * as chats from '../shared/docs/chats.ts';
import {mergeImages, mergeVoice, readImages, readSocial, readVoice, socialDoc} from '../shared/docs/settings.ts';

test('cleanFormat is the same check as scripts/new-video.mjs', async () => {
  const cli = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../scripts/new-video.mjs')).href)) as {cleanFormat: (v: unknown) => unknown};
  const cases = [{width: 1080, height: 1920, fps: 30, lufs: -14}, {width: 1081, height: 99999, fps: 60, lufs: -40}, {width: 1080, height: 1920, fps: 29, lufs: -14}, {width: 'x'}, null, undefined, {width: 720, height: 1280, fps: 24, lufs: -3.33}];
  for (const c of cases) assert.deepEqual(cleanFormat(c), cli.cleanFormat(c), JSON.stringify(c));
});

test('a profile: defaults under what the document has; a change keeps the rest and checks the style', () => {
  assert.equal(readProfile(null).language, 'español');
  assert.equal(readProfile({audience: 'freelancers'}).audience, 'freelancers');
  const p = mergeProfile({name: 'Cris', audience: 'a'}, {audience: '  b  ', language: ''}, () => false);
  assert.deepEqual([p.name, p.audience, p.language], ['Cris', 'b', 'español']);
  assert.throws(() => mergeProfile({}, {style: 'no-existe'}, () => false), /ese estilo no existe/);
  assert.equal(mergeProfile({}, {style: 'collage'}, (id) => id === 'collage').style, 'collage');
});

test('the audience: read forgivingly, and a save says when the "who" changed', () => {
  const a = readAudience({wants: [{want: 'ahorrar'}, {}], problems: ['x', 'x', ''], levels: [{problem: ''}]}, 'jóvenes');
  assert.deepEqual([a.who, a.wants.length, a.problems, a.levels.length], ['jóvenes', 1, ['x'], 0]);
  assert.deepEqual(mergeAudience(a, {result: 'r'}).who, null);
  const m = mergeAudience(a, {who: 'adultos', result: 'r'});
  assert.equal(m.who, 'adultos');
  assert.equal(m.doc.result, 'r');
  assert.equal('who' in m.doc, false);
});

test('a board that is not an object stops instead of becoming empty; none yet is the default lists', () => {
  assert.deepEqual(ideas.readBoard(undefined).lists.map((l) => l.name), ideas.DEFAULT_LISTS);
  assert.throws(() => ideas.readBoard(null, 'projects/x/ideas.json'), (e: Error & {status?: number}) => e.status === 500 && e.message.includes('projects/x/ideas.json'));
});

test('voice: the defaults under what is saved, and a change keeps each field in range', () => {
  assert.equal(readVoice(null).model, 'eleven_v4');
  assert.equal(readVoice({speed: 1}).speed, 1);
  const v = mergeVoice({voiceId: 'a', voiceName: 'Ana'}, {speed: 9, stability: -1, voiceName: null, nope: 1});
  assert.deepEqual([v.voiceId, v.voiceName, v.speed, v.stability], ['a', null, 1.2, 0]);
  assert.equal('nope' in v, false);
});

test('images: keyless sources stay on; only the ones with a key change', () => {
  const i = mergeImages({pexels: false}, {commons: false, generated: true, pexels: 'sí'});
  assert.deepEqual([i.commons, i.generated, i.pexels], [true, true, false]);
  assert.equal(readImages(undefined).generated, false);
});

test('social: the saved one, else the first with a key, else Apify; an unknown one is refused', () => {
  assert.equal(readSocial({source: 'scrapecreators'}, () => false), 'scrapecreators');
  assert.equal(readSocial(null, (k) => k === 'SCRAPECREATORS_API_KEY'), 'scrapecreators');
  assert.equal(readSocial({source: 'otro'}, () => false), 'apify');
  assert.throws(() => socialDoc('otro'), /fuente desconocida/);
});

test('sources: none yet is empty, a broken document stops a change, and removing a source takes its results', () => {
  assert.deepEqual(sources.readSources(undefined), []);
  assert.throws(() => sources.readItems(null), /no se puede leer sources\/items.json/);
  const all = sources.readSources({sources: [{id: 's1', name: 'Blog', links: ['https://a.com/blog']}, {nope: 1}]});
  assert.deepEqual(all.map((s) => [s.id, s.links[0].label, s.enabled]), [['s1', 'a.com', true]]);
  const items = sources.readItems({items: [{id: 'i1', source: 's1', title: 'Uno', state: 'raro'}, {id: 'i2', source: 'otra', title: 'Dos'}]});
  assert.equal(items[0].state, 'new');
  assert.deepEqual(sources.removeSource(all, items, 'blog'), ['i1']);
  assert.deepEqual([all.length, items.map((i) => i.id)], [0, ['i2']]);
});

test('sources: the table searches the text too when it can read it', () => {
  const all = sources.readSources({sources: [{id: 's1', name: 'Blog'}]});
  const items = sources.readItems({items: [{id: 'i1', source: 's1', title: 'Uno'}, {id: 'i2', source: 's1', title: 'Dos'}]});
  assert.equal(sources.listItems(items, all, {q: 'cifra'}).total, 0);
  assert.deepEqual(sources.listItems(items, all, {q: 'cifra'}, (id) => (id === 'i2' ? 'una cifra récord' : '')).rows.map((r) => r.id), ['i2']);
  const {markdown} = sources.editItem(items, 'i1', {state: 'used', tags: 'IA, ia, Nube'});
  assert.deepEqual([items[0].state, items[0].tags, markdown], ['used', ['ia', 'nube'], null]);
  assert.throws(() => sources.editItem(items, 'i1', {state: 'otro'}), /estado no válido/);
});

test('automations: a broken document stops a change; steps are checked against where the rules run', () => {
  assert.deepEqual(automations.readStore(undefined), {automations: [], runs: []});
  assert.deepEqual(automations.readStore({automations: []}).runs, [], 'the synced document has no runs');
  assert.throws(() => automations.readStore({automations: 'x'}), {status: 500});
  const ctx: automations.StepContext = {
    agents: [{id: 'claude', label: 'Claude', models: [{id: 'opus', efforts: ['high']}]}],
    sources: new Set(['s1']),
    isFollowed: (u) => u === 'ana',
    ownReel: (code) => {
      if (code !== 'ABC') throw Object.assign(new Error('ese reel no está en Mi cuenta: elige otro'), {status: 400});
      return {code: 'ABC', label: 'Mi reel'};
    },
  };
  const s = automations.readStore(undefined);
  const steps = [{type: 'agent', prompt: ' haz algo ', agent: 'claude', model: 'opus', effort: 'high'}, {type: 'sources', sources: ['s1']}, {type: 'post', code: 'ABC'}, {type: 'external', username: 'ana', limit: 5}];
  const a = automations.add(s, {name: ' Diaria ', cron: '0  9 * * *', steps}, ctx, 1);
  assert.deepEqual({name: a.name, cron: a.cron, enabled: a.enabled, created: a.created}, {name: 'Diaria', cron: '0 9 * * *', enabled: true, created: 1});
  assert.deepEqual(a.steps[0], {type: 'agent', prompt: 'haz algo', agent: 'claude', model: 'opus', effort: 'high'});
  assert.deepEqual(a.steps[2], {type: 'post', code: 'ABC', label: 'Mi reel'});
  assert.throws(() => automations.add(s, {name: 'x', cron: '0 9 * * *', steps: [{type: 'agent', prompt: 'p', agent: 'claude', model: 'haiku'}]}, ctx), /no tiene el modelo/);
  assert.throws(() => automations.add(s, {name: 'x', cron: '61 * * * *', steps}, ctx), /cron/);
  assert.throws(() => automations.add(s, {name: 'x', cron: '0 9 * * *', steps: [{type: 'sources', sources: ['gone']}]}, ctx), /fuente/);
  // What it already pointed to stays, even if it's gone now: a broken flow can still be turned off.
  const gone = {...ctx, sources: new Set<string>(), isFollowed: () => false, ownReel: ctx.ownReel};
  automations.edit(s, a.id, {name: 'Diaria', cron: '0 9 * * *', enabled: false, steps}, {...gone, ownReel: () => assert.fail('the reel it had is kept')});
  assert.equal(s.automations[0].enabled, false);
  // Where the agents aren't known (the web before his motor says), a well-formed choice is kept as it is.
  automations.edit(s, a.id, {name: 'Diaria', cron: '0 9 * * *', steps: [{type: 'agent', prompt: 'p', agent: 'codex', model: 'gpt', effort: ''}]}, {...ctx, agents: null});
  assert.equal((s.automations[0].steps[0] as {agent?: string}).agent, 'codex');
  assert.throws(() => automations.edit(s, a.id, {name: 'D', cron: '0 9 * * *', steps: [{type: 'agent', prompt: 'p', agent: '../x'}]}, {...ctx, agents: null}), /agente/);
  assert.deepEqual(automations.needs({steps: [{type: 'post'}, {type: 'agent'}]}), {sources: false, external: false, post: true, agents: true});
  automations.remove(s, a.id);
  assert.equal(s.automations.length, 0);
  assert.throws(() => automations.remove(s, a.id), {status: 404});
});

test('Mi cuenta: each reel\'s row, the account\'s numbers and the table, as the index has them', () => {
  const files = (views: number | null, extra: string[] = [], o: Partial<own.OwnFiles> = {}): own.OwnFiles => ({reel: {caption: 'Ahorro fácil', views, likes: 10, comments: 0, duration: 40, posted: '2026-11-01T00:00:00Z'}, analysis: null, transcript: null, insights: null, files: new Set(['reel.json', ...extra]), ...o});
  const rows = [
    own.ownRow('AAAAA1', files(100)),
    own.ownRow('AAAAA2', files(200, ['transcript.json', 'hook.jpg'], {transcript: {text: 'hola', wps: 2} as never})),
    own.ownRow('AAAAA3', files(300, [], {analysis: {topic: 'Pensiones'} as never, insights: {metrics: {avgWatchMs: 20_000, saves: 4}}})),
    own.ownRow('AAAAA4', files(400, [], {reel: {error: 'caducó', views: 400}})),
    own.ownRow('AAAAA5', files(null)),
  ];
  assert.deepEqual(rows.map((r) => r.state), ['pending', 'processed', 'ready', 'error', 'pending']);
  assert.equal(rows[2].retention, 0.5);
  assert.equal(rows[0].engagement, 0.1);
  const r = own.withRatios(rows);
  assert.equal(r.median, null); // 4 with views: fewer than 5
  const more = own.withRatios([...rows, own.ownRow('AAAAA6', files(500))]);
  assert.equal(more.median, 300);
  const s = own.summary(more.rows, more.median);
  assert.deepEqual(s.top.map((x) => x.code), ['AAAAA6', 'AAAAA4', 'AAAAA3']);
  assert.equal('search' in s.top[0], false);
  assert.deepEqual(s.states, {pending: 3, processed: 1, ready: 1, error: 1});
  const page = own.list(more.rows, own.listQuery({sort: 'views', desc: 'false', state: 'unanalysed'}));
  assert.deepEqual(page.rows.map((x) => x.code), ['AAAAA1', 'AAAAA2', 'AAAAA6', 'AAAAA5']); // no views: last
  assert.deepEqual(own.list(more.rows, own.listQuery({q: 'pension'})).rows.map((x) => x.code), ['AAAAA3']);
  assert.equal(own.rankOf(more.rows, more.rows[2]), 3);
  assert.equal(own.rankOf(more.rows, more.rows[4]), 0);
  assert.equal(own.usernameOf('https://www.instagram.com/Mi.Cuenta/'), 'mi.cuenta');
  assert.equal(own.usernameOf('@ana_1'), 'ana_1');
  assert.equal(own.usernameOf('https://www.instagram.com/reel/ABC123/'), null);
  assert.equal(own.usernameOf('dos cuentas'), null);
});

test('Mi cuenta\'s jobs: a download\'s size, the reels to analyse', () => {
  assert.deepEqual(cleanJob('account.fetch', {limit: 20}).params, {limit: 20});
  assert.throws(() => cleanJob('account.fetch', {limit: 0}), /reels/);
  assert.deepEqual(cleanJob('account.analyse', {all: true, codes: ['x']}).params, {all: true});
  assert.deepEqual(cleanJob('account.analyse', {codes: ['AAAAA1', 'AAAAA1']}).params, {codes: ['AAAAA1']});
  assert.throws(() => cleanJob('account.analyse', {codes: ['../x']}), /reel no es válido/);
  assert.throws(() => cleanJob('account.analyse', {}), /elige los reels/);
  assert.throws(() => cleanJob('account.refresh', {}), /reel no es válido/);
});

test('Auditoría: the view, his settings, a report\'s state; a broken document stops a change', () => {
  assert.throws(() => audit.readStore([]), /no se puede leer/);
  assert.throws(() => audit.readStore(null), /no se puede leer/);
  const s = audit.readStore(undefined);
  assert.deepEqual(s.settings, audit.DEFAULTS);
  const report = (id: string, slug: string, status: string, scriptHash: string, finished: number | null = null) => ({id, slug, title: slug, trigger: 'manual', script: 'x', scriptHash, prompt: '', created: 1, finished, status, state: 'open', reviewers: [], summary: '', findings: [], error: ''}) as never;
  s.reports.push(report('r1', 'uno', 'done', 'h:a', 5), report('r2', 'dos', 'running', 'h:b'), report('r3', 'dos', 'queued', 'h:b'));
  const hash = (t: string) => `h:${t}`;
  const models = audit.modelOptions('claude', [{id: '', label: 'Predeterminado', efforts: []}, {id: 'sonnet', label: 'Sonnet', efforts: ['high', 'low']}]);
  assert.equal(models[0].label, 'Predeterminado (Sonnet)');
  const videos = [{slug: 'uno', title: 'Uno', script: 'b', placeholder: false, updated: 1}, {slug: 'dos', title: '', script: 'b', placeholder: false, updated: 2}, {slug: 'tres', title: 'Tres', script: 'z', placeholder: true, updated: 3}];
  const v = audit.view(s, videos, (id) => id === 'r3', hash, 'Claude Code', models, new Set(['tres']));
  assert.deepEqual(v.reports.map((r) => [r.id, r.status, r.stale]), [['r3', 'queued', false], ['r2', 'interrupted', false], ['r1', 'done', true]]);
  assert.deepEqual(v.videos.map((x) => [x.slug, x.title, x.script, x.stale, x.busy, x.lastAudit]), [['tres', 'Tres', false, false, true, null], ['dos', 'dos', true, false, true, null], ['uno', 'Uno', true, true, false, 5]]);
  assert.throws(() => audit.setSettings(s, {model: 'opus'}, 'Claude Code', models, () => ({})), /no tiene ese modelo/);
  audit.setSettings(s, {model: 'sonnet', effort: 'low', prompt: '  solo cifras ', auto: true}, 'Claude Code', models, () => ({uno: 'h:b'}));
  assert.deepEqual([s.settings.model, s.settings.effort, s.settings.prompt, s.settings.auto, s.seen.uno], ['sonnet', 'low', 'solo cifras', true, 'h:b']);
  audit.setState(s, 'r1', 'resolved');
  assert.equal(s.reports[0].state, 'resolved');
  assert.throws(() => audit.setState(s, 'r1', 'otro'), /no existe/);
  assert.throws(() => audit.remove(s, 'r3', true), /detenla/);
  audit.remove(s, 'r1', false);
  assert.equal(s.reports.length, 2);
  assert.equal(audit.hashable('Lámina 2 (cifra-real, «Título»): El 40 % ahorra'), 'El 40 % ahorra');
  assert.equal(audit.scriptOf(audit.slidesOf({slides: [{id: 'a', title: 'T', text: 'uno  dos'}, {id: 'a', text: 'repetida'}, {id: 'b', text: ' '}]})), 'Lámina 1 (a, «T»): uno dos');
  assert.deepEqual(cleanJob('audit.run', {slugs: ['uno', 'uno']}).params, {slugs: ['uno']});
  assert.throws(() => cleanJob('audit.run', {slugs: ['../x']}), /elige/);
  assert.throws(() => cleanJob('audit.stop', {report: 'zz'}), /no es válido/);
});

test('Perfil de audiencia: what a suggestion takes from the page, bounded', () => {
  assert.deepEqual(cleanJob('audience.suggest', {kind: 'levels', extra: 1}), {type: 'audience.suggest', params: {kind: 'levels'}, ask: true});
  assert.deepEqual(cleanJob('audience.suggest', {kind: 'problems', pillars: ['Ahorro', 3]}).params, {kind: 'problems', pillars: ['Ahorro']});
  const w = cleanJob('audience.suggest', {kind: 'wants', only: ['Ahorrar'], wants: [{want: 'Ahorrar', so1: 'x', so2: '', hack: true}, 'no']}).params;
  assert.deepEqual(w, {kind: 'wants', only: ['Ahorrar'], wants: [{want: 'Ahorrar', so1: 'x', so2: ''}, {}]});
  assert.throws(() => cleanJob('audience.suggest', {kind: 'otra'}), /no existe/);
});

test('a video\'s page: its edits, reviews and carousel slides, each checked', () => {
  assert.deepEqual(cleanJob('reel.style', {slug: 'uno', style: 'collage'}), {type: 'reel.style', params: {slug: 'uno', style: 'collage'}, ask: true});
  assert.throws(() => cleanJob('reel.style', {slug: '../x', style: 'collage'}), /no existe/);
  assert.deepEqual(cleanJob('reel.voice', {slug: 'uno', voiceId: ''}).params, {slug: 'uno'});
  assert.deepEqual(cleanJob('carousel.edit', {slug: 'uno', op: 'remove', id: 's1'}).params, {slug: 'uno', op: 'remove', id: 's1'});
  assert.throws(() => cleanJob('carousel.edit', {slug: 'uno', op: 'rm', id: 's1'}), /no existe/);
  assert.throws(() => cleanJob('carousel.edit', {slug: 'uno', op: 'order', order: ['../x']}), /orden/);
  assert.equal(cleanJob('carousel.render', {slug: 'uno'}).ask, false);
  assert.deepEqual(cleanJob('check.run', {slug: 'uno', check: 'hook', force: 1}).params, {slug: 'uno', check: 'hook', force: false});
  assert.throws(() => cleanJob('check.run', {slug: 'uno', check: 'otra'}), /no existe/);
  assert.deepEqual(cleanJob('check.model', {check: 'audience', model: ''}).params, {check: 'audience', model: ''});
  assert.throws(() => cleanJob('beats.suggest', {slug: 'uno', text: ' '}), /vacío/);
});

test("the web's chat: a message's job, checked before it is queued", () => {
  const ok = cleanJob('chat.turn', {key: 'un-video', chat: 'abcd12', text: '  cambia el gancho  ', model: 'haiku', context: {page: 'reel', x: {deep: 1}}, refs: [{account: 'a'}]});
  assert.deepEqual(ok.params, {key: 'un-video', chat: 'abcd12', text: 'cambia el gancho', model: 'haiku', context: {page: 'reel'}});
  assert.deepEqual(cleanJob('chat.turn', {key: '_general', chat: 'abcd12', text: 'hola', create: {kind: 'carousel', from: 'un-video', format: 'x'}}).params.create, {kind: 'carousel', from: 'un-video'});
  assert.throws(() => cleanJob('chat.turn', {key: '_general', chat: 'abcd12', text: '   '}), /mensaje vacío/);
  assert.throws(() => cleanJob('chat.turn', {key: '../x', chat: 'abcd12', text: 'hola'}));
  assert.throws(() => cleanJob('chat.turn', {key: '_general', chat: '../a', text: 'hola'}), /conversación/);
  assert.throws(() => cleanJob('chat.turn', {key: 'un-video', chat: 'abcd12', text: 'hola', create: {kind: 'video'}}), /conversación general/);
  assert.throws(() => cleanJob('chat.turn', {key: '_general', chat: 'abcd12', text: 'x'.repeat(20_001)}), /demasiado largo/);
});

test('conversations: a store read forgivingly, its list rows, and a turn merged without repeating items', () => {
  const old = chats.readStore({sessionId: 's', items: [{id: 'a', role: 'user', text: 'hola', comments: [], ts: 5}]});
  assert.equal(old.old, true);
  assert.equal(old.store.chats[0].sessionId, 's');
  const {store} = chats.readStore({active: 'zz', chats: [{id: 'x1', items: null, closed: true}, {id: 'x2', items: []}, 'basura']});
  assert.deepEqual(store.chats.map((c) => c.id), ['x1', 'x2']);
  assert.equal(store.active, 'x2', 'a missing active is the last open one');
  assert.equal(chats.readStore(null).store.chats.length, 1);

  const c: chats.Chat = {id: 'c1', sessionId: 's', items: [{id: 'u', role: 'user', text: 'un titulo', comments: [], ts: 1}, {id: 'r', role: 'assistant', text: 'ok', ts: 2}], created: 1, seenAt: 1};
  assert.deepEqual(chats.metaOf(c, true), {id: 'c1', title: 'un titulo', created: 1, lastTs: 2, running: true, unread: true, closed: false, agent: 'claude'});
  assert.deepEqual(chats.withTurn(c.items, [c.items[1], {id: 'n', role: 'assistant', text: 'nuevo', ts: 3}]).map((i) => i.id), ['u', 'r', 'n']);
  assert.equal(chats.keyOfChatPath(chats.chatPath('un-video')), 'un-video');
  assert.equal(chats.keyOfChatPath('chats/../x.json'), null);
  assert.ok(chats.CHAT_ID.test(chats.newChatId()));
});

test("a turn's report fits what the account keeps: long parts cut, the oldest items left out", () => {
  const big = 'x'.repeat(20_000);
  const items = Array.from({length: 12}, (_, i) => ({id: `t${i}`, role: 'tool' as const, name: 'Bash', result: big, ts: i}));
  const r = chats.fitReport({key: 'k', chat: 'c', started: 1, live: big, tool: null, items: [{id: 'a', role: 'assistant', text: big, ts: 0}, ...items], context: null}, 8000);
  assert.ok(JSON.stringify(r).length <= 8000);
  assert.ok(r.live.length <= 6001);
  assert.ok((r.omitted ?? 0) > 0);
  assert.equal(r.items.at(-1)!.id, 't11', 'the newest stay');
});
