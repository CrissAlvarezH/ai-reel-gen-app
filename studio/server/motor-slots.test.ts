// The central motor's turns and spending (the cloud's docs/motor-central.md §4–§6): slots by class, each job's Claude
// credential and model as its owner's plan allows, and what each job used, reported when it ends. Claude's output is
// a sample of its stream-json: nothing here calls a model.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {after, test} from 'node:test';
import {fakeCloud, type FakeProject} from './sync-fake-cloud.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-slots-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
process.env.REEL_STUDIO_MOTOR = '1';
process.env.REEL_STUDIO_MOTOR_TOKEN = 'credencial-del-motor';
process.env.REEL_STUDIO_SLOTS = 'render:1, agent:2, light:0, otra:5';
process.env.REEL_STUDIO_SERVICE_ANTHROPIC_API_KEY = 'sk-ant-del-servicio';
process.env.ANTHROPIC_API_KEY = 'sk-ant-de-esta-maquina'; // never reaches a job
process.env.CLAUDE_CODE_OAUTH_TOKEN = 'token-de-esta-maquina';

const fake = fakeCloud();
process.env.REEL_STUDIO_CLOUD_URL = await fake.listen();
after(() => fake.close());

const workspace = await import('./workspace.ts');
const isolation = await import('./isolation.ts');
const motorJobs = await import('./motor-jobs.ts');
const cloud = await import('./cloud.ts');
const syncQueue = await import('./sync-queue.ts');
after(() => syncQueue.stopSync());
const {CENTRAL_DEVICE, jobClass} = await import('../shared/docs/jobs.ts');
const models = await import('../shared/docs/models.ts');

const job = (id: string, type = 'automation.stop') => ({id, projectId: 'p', type: type as 'automation.stop', params: {}});
const service = {kind: 'service' as const, env: {}, models: []};

test('the slots: from REEL_STUDIO_SLOTS, a class not said keeps its default, and each job takes its class', () => {
  assert.deepEqual(workspace.SLOTS, {render: 1, agent: 2, light: 0});
  assert.deepEqual(workspace.parseSlots({agent: 9, render: -1, light: 2.5}), {render: 1, agent: 9, light: 6});
  assert.deepEqual(workspace.parseSlots(''), workspace.DEFAULT_SLOTS);
  assert.equal(jobClass('carousel.render'), 'render');
  assert.equal(jobClass('automation.run'), 'agent');
  assert.equal(jobClass('research.search'), 'light');
  assert.equal(jobClass('no.existe'), 'light');
});

test('a slot is taken while its job runs and freed when it ends, whatever the end', async () => {
  const realFinish = cloud.motorApi.finish;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  cloud.motorApi.finish = async () => (await gate, {ok: true as const});
  const a = motorJobs.slots.run({...job('s1', 'automation.run'), projectId: randomUUID(), ownerId: 3});
  const b = motorJobs.slots.run({...job('s2', 'carousel.render'), projectId: randomUUID(), ownerId: 3});
  await new Promise((r) => setTimeout(r, 30));
  try {
    assert.deepEqual(motorJobs.slots.free(), {render: 0, agent: 1, light: 0});
  } finally {
    release();
  }
  await Promise.all([a, b]); // both fail (their projects aren't anywhere): the slots come back all the same
  assert.deepEqual(motorJobs.slots.free(), {render: 1, agent: 2, light: 0});
  cloud.motorApi.finish = realFinish;
  await cloud.motorApi.claim(motorJobs.slots.free());
  assert.deepEqual(fake.log.find((r) => r.url === '/api/motor/jobs/claim')?.body, {slots: {render: 1, agent: 2, light: 0}}, 'the claim says what is free');
});

test("a Claude process gets only its job's credential: the service's key, the user's own, or the plan's subscription", async () => {
  assert.throws(() => isolation.agentEnv(), /fuera de un trabajo/, "no job: it doesn't run on this computer's login");
  const env = (claude: Parameters<typeof isolation.runIsolated>[4]) => isolation.runIsolated(job('c'), 'p', {ELEVENLABS_API_KEY: 'sk-el-suya'}, () => isolation.agentEnv({REEL_STUDIO: 'x'}), claude);

  const svc = await env(service);
  assert.equal(svc.ANTHROPIC_API_KEY, 'sk-ant-del-servicio');
  assert.equal(svc.CLAUDE_CODE_OAUTH_TOKEN, undefined, "not this computer's token");
  assert.equal(svc.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, '1', "and not in what the agent runs");
  assert.equal(svc.REEL_STUDIO_MOTOR_TOKEN, undefined);
  assert.equal(svc.REEL_STUDIO_SERVICE_ANTHROPIC_API_KEY, undefined);
  assert.equal(svc.ELEVENLABS_API_KEY, 'sk-el-suya');
  assert.equal(svc.REEL_STUDIO, 'x');

  const own = await env({kind: 'own_key', env: {ANTHROPIC_API_KEY: 'sk-ant-del-usuario'}, models: []});
  assert.equal(own.ANTHROPIC_API_KEY, 'sk-ant-del-usuario');
  assert.equal(own.CLAUDE_CODE_OAUTH_TOKEN, undefined);

  const sub = await env({kind: 'subscription', env: {CLAUDE_CODE_OAUTH_TOKEN: 'token-del-plan-interno'}, models: []});
  assert.equal(sub.CLAUDE_CODE_OAUTH_TOKEN, 'token-del-plan-interno');
  assert.equal(sub.ANTHROPIC_API_KEY, undefined, "an API key would win over the subscription's token");

  await assert.rejects(env({error: 'Tu plan usa tu propia clave de Claude'}), /tu propia clave/);
  await assert.rejects(env(null), /fuera de un trabajo/, 'a job without one (an account from before it) neither');
  const plain = await isolation.runIsolated(job('d'), 'p', {}, () => isolation.jobEnv(), service);
  assert.equal(plain.ANTHROPIC_API_KEY, undefined, 'a render or a tool: no Claude credential at all');
});

test("the model: as asked if the plan allows it, else the plan's best", async () => {
  assert.equal(models.modelFamily('claude-opus-5-5'), 'opus');
  assert.equal(models.modelFamily('claude-sonnet-5-5[1m]'), 'sonnet');
  assert.equal(models.modelFamily('gpt-5'), null);
  assert.equal(models.modelAllowed('opus', ['haiku', 'sonnet']), false);
  assert.equal(models.modelAllowed('', ['haiku']), true, "the CLI's default: the motor puts the plan's");
  assert.equal(models.modelAllowed('opus', []), true, 'no families: all');
  const pick = (m: string | undefined, allowed: string[]) => isolation.runIsolated(job('m'), 'p', {}, () => isolation.jobModel(m), {...service, models: allowed});
  assert.equal(await pick('opus', ['haiku', 'sonnet']), 'sonnet');
  assert.equal(await pick('haiku', ['haiku', 'sonnet']), 'haiku');
  assert.equal(await pick(undefined, ['haiku', 'sonnet', 'opus']), 'opus');
  assert.equal(await pick('fable', []), 'fable');
  assert.equal(isolation.jobModel('opus'), 'opus', 'outside a job, as asked');
});

// A turn of Claude Code (-p --output-format stream-json --verbose), trimmed.
const TURN = [
  {type: 'system', subtype: 'init', session_id: 's1', model: 'claude-sonnet-5-5', tools: []},
  {type: 'assistant', message: {content: [{type: 'text', text: 'Hola'}], usage: {input_tokens: 3, cache_creation_input_tokens: 1200, cache_read_input_tokens: 0, output_tokens: 9}}},
  {type: 'result', subtype: 'success', is_error: false, result: 'Hola', total_cost_usd: 0.01, usage: {input_tokens: 3, cache_creation_input_tokens: 1200, cache_read_input_tokens: 0, output_tokens: 9}, modelUsage: {'claude-sonnet-5-5': {inputTokens: 3, outputTokens: 9, cacheReadInputTokens: 0, cacheCreationInputTokens: 1200, costUSD: 0.01, contextWindow: 200000}, 'claude-haiku-5-5': {inputTokens: 500, outputTokens: 40, cacheReadInputTokens: 2000, cacheCreationInputTokens: 0}}},
].map((e) => JSON.stringify(e));

test("each Claude turn's tokens are metered to its job, by model and with its credential", async () => {
  // An older CLI: no modelUsage, the model from init.
  assert.deepEqual(isolation.claudeUsage({type: 'result', usage: {input_tokens: 10, output_tokens: 5}}, 'claude-opus-5-5'), [{kind: 'agent_tokens', model: 'claude-opus-5-5', input: 10, output: 5, cacheRead: 0, cacheWrite: 0}]);
  assert.deepEqual(isolation.claudeUsage({type: 'assistant'}, 'x'), []);

  const s = await isolation.runIsolated(job('t1'), 'p', {}, async () => {
    for (let turn = 0; turn < 2; turn++) {
      const out = new PassThrough();
      isolation.meterClaude(out);
      const text = TURN.join('\n') + '\n';
      out.write(text.slice(0, 150)); // lines arrive cut anywhere
      out.write(text.slice(150, 400));
      out.end(text.slice(400));
    }
    await new Promise((r) => setImmediate(r));
    return isolation.currentJob()!;
  }, {kind: 'own_key', env: {ANTHROPIC_API_KEY: 'k'}, models: []});
  const events = motorJobs.usageOf(s, 'abc123');
  assert.deepEqual(
    events.map((e) => [e.key, e.model, e.credential, e.input, e.output, e.cacheRead, e.cacheWrite]),
    [
      ['agent_tokens.claude-sonnet-5-5.own_key.abc123', 'claude-sonnet-5-5', 'own_key', 6, 18, 0, 2400],
      ['agent_tokens.claude-haiku-5-5.own_key.abc123', 'claude-haiku-5-5', 'own_key', 1000, 80, 4000, 0],
    ],
    'two turns add up, one line per model',
  );
});

test('when a job ends, the motor reports what it used: what it metered and the voice its tools wrote', async () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const p: FakeProject = fake.addProject(randomUUID(), 'cami', 'Cami');
  Object.assign(p, {origin: 'web', primaryDeviceId: CENTRAL_DEVICE, rev: 1});
  p.entries.set('ideas.json', {path: 'ideas.json', rev: 1, sha256: sha('{}'), size: 2, mtime: Date.now(), deleted: false, storage: 'doc', content: '{}'});
  fake.ctl.keys = {u1: {ELEVENLABS_API_KEY: 'sk-de-cami'}, u2: {ELEVENLABS_API_KEY: 'sk-de-cami'}};
  fake.ctl.credentials = {u1: service, u2: service};
  await motorJobs.runJob({id: 'u1', projectId: p.id, ownerId: 5, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});
  assert.equal(fake.log.filter((r) => r.url === '/api/motor/usage').length, 0, 'nothing used, nothing reported');

  // tools/tts.py wrote its characters (and the agent a line of its own, which doesn't count).
  const file = path.join(workspace.projectDir(p.id), '.reel-studio', 'usage-u2.jsonl');
  fs.writeFileSync(file, [{kind: 'tts_chars', amount: 420, provider: 'elevenlabs'}, {kind: 'tts_chars', amount: 80}, {kind: 'agent_tokens', amount: 1}, {kind: 'tts_chars', amount: -5}].map((e) => JSON.stringify(e)).join('\n') + '\nbasura\n');
  await motorJobs.runJob({id: 'u2', projectId: p.id, ownerId: 5, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});
  const sent = fake.log.filter((r) => r.url === '/api/motor/usage');
  assert.equal(sent.length, 1);
  const body = sent[0].body as {jobId: string; events: {key: string; kind: string; amount: number; credential?: string}[]};
  assert.equal(body.jobId, 'u2');
  assert.deepEqual(body.events.map((e) => [e.kind, e.amount, e.credential]), [['tts_chars', 500, 'own_key']]);
  assert.match(body.events[0].key, /^tts_chars\.elevenlabs\.own_key\.[0-9a-f]{6}$/);
  assert.equal(fs.existsSync(file), false, 'the file goes once read');
  const order = fake.log.map((r) => r.url).filter((u) => u === '/api/motor/usage' || u === '/api/motor/jobs/u2/finish');
  assert.deepEqual(order, ['/api/motor/usage', '/api/motor/jobs/u2/finish'], 'reported before it ends');
});

test("the scraper: the user's key if they have one, else the service's, used here and metered as which", async () => {
  process.env.REEL_STUDIO_SERVICE_APIFY_TOKEN = 'apify-del-servicio';
  const which = (keys: Record<string, string>) => isolation.runIsolated(job('k'), 'p', keys, () => isolation.keyOf('APIFY_TOKEN'));
  assert.deepEqual(await which({APIFY_TOKEN: 'apify-suyo'}), {value: 'apify-suyo', credential: 'own_key'});
  assert.deepEqual(await which({}), {value: 'apify-del-servicio', credential: 'service'});
  const env = await isolation.runIsolated(job('k'), 'p', {}, () => isolation.jobEnv());
  assert.equal(env.APIFY_TOKEN, undefined, "the service's never goes to a job's process");
  assert.equal(isolation.keyOf('APIFY_TOKEN'), null, 'outside a job, none');
  delete process.env.REEL_STUDIO_SERVICE_APIFY_TOKEN;
});
