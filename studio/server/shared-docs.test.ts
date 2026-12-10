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
