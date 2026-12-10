// A chat.turn job (the web's chat, server/chat-job.ts) with a stand-in CLI (server/fake-claude.mjs): the turn goes in
// the conversation the web named, with the job's id on his message, reports while it runs, ends with the reply, and
// stops when the web cancels it. Temp workspace; nothing calls Claude.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import type {TurnOptions} from './agent.ts';
import type {Following} from './chat-job.ts';
import type {ChatTurnReport} from '../shared/types.ts';
import type {ClaimedJob} from '../shared/docs/jobs.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-chat-job-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
fs.mkdirSync(path.join(root, 'projects/p/videos/un-video'), {recursive: true});
fs.writeFileSync(path.join(root, 'projects/p/project.json'), JSON.stringify({name: 'p', created: 1}));
fs.writeFileSync(path.join(root, 'projects/p/videos/un-video/style.txt'), 'collage-semitono\n');

const turns: TurnOptions[] = [];
const fake = path.join(import.meta.dirname, 'fake-claude.mjs');
const {claude} = await import('./agent.ts');
claude.turn = (o) => {
  turns.push(o);
  const p = spawn(process.execPath, [fake, '-p', '--output-format', 'stream-json'], {stdio: 'pipe', env: {...process.env, FAKE_CLAUDE_DELAY_MS: '120'}});
  p.stdin.end(JSON.stringify({type: 'user', message: {role: 'user', content: o.prompt}}));
  return p;
};
const ws = await import('./workspace.ts');
const chat = await import('./chat.ts');
const {chatTurn, WEB_SYSTEM} = await import('./chat-job.ts');
ws.openProject('p');

const job = (id: string, params: Record<string, unknown>): ClaimedJob => ({id, projectId: 'p', type: 'chat.turn', params});
// What the motor's follow does, quicker: reports every 50 ms until the turn ends; `cancelAfter` asks it to stop.
function following(reports: ChatTurnReport[], cancelAfter?: number) {
  return async (_job: ClaimedJob, w: Following, stop: () => void) => {
    let over = false;
    void w.done.then(() => (over = true));
    const t0 = Date.now();
    while (!over) {
      reports.push(w.report().data as ChatTurnReport);
      if (cancelAfter !== undefined && Date.now() - t0 > cancelAfter) stop();
      await new Promise((r) => setTimeout(r, 50));
    }
  };
}

test("a web message runs a whole turn in that video's conversation and reports it", async () => {
  const reports: ChatTurnReport[] = [];
  const end = await chatTurn('p', {key: 'un-video', chat: 'webchat1', text: 'cambia el gancho'}, job('41', {}), following(reports));
  assert.equal(end.ok, true);
  assert.equal(end.stopped, false);
  assert.equal(end.key, 'un-video');
  assert.match(end.text, /Recibido: «cambia el gancho»/);
  assert.match(turns.at(-1)!.systemPrompt, new RegExp(WEB_SYSTEM.slice(0, 40)));

  // While it ran: his message (with the job's id, the one the web shows while it waits) and the reply coming in.
  assert.ok(reports.length > 2);
  assert.ok(reports.some((r) => r.live.length > 0 || r.tool), 'the reply as it comes');
  const first = reports[0].items[0];
  assert.equal(first?.id, 'j41');
  assert.equal(first?.role === 'user' && first.text, 'cambia el gancho');
  // At the end: the whole turn, the reply included.
  assert.equal(end.report.key, 'un-video');
  assert.equal(end.report.started, null);
  assert.ok(end.report.items.some((i) => i.role === 'assistant' && /agente falso/.test(i.text)));

  // In the conversation's file, as the app writes it (it syncs to the app and the web).
  const file = JSON.parse(fs.readFileSync(path.join(root, 'projects/p/chats/un-video.json'), 'utf8'));
  assert.deepEqual(file.chats.map((x: {id: string}) => x.id), ['webchat1'], 'no empty tab beside it');
  const c = file.chats.find((x: {id: string}) => x.id === 'webchat1');
  assert.equal(c.items[0].id, 'j41');
  assert.ok(c.items.length >= 2);
});

test('the next message goes on in the same conversation, and the report only has the new turn', async () => {
  const before = chat.itemsOf('un-video', 'webchat1').length;
  const end = await chatTurn('p', {key: 'un-video', chat: 'webchat1', text: 'y el título'}, job('42', {}), following([]));
  assert.equal(end.report.items[0].id, 'j42');
  assert.equal(chat.itemsOf('un-video', 'webchat1').length, before + end.report.items.length);
});

test("the web's model and effort are kept on the conversation", async () => {
  await chatTurn('p', {key: chat.GENERAL, chat: 'webchat2', text: 'hola', model: 'haiku', effort: 'low'}, job('43', {}), following([]));
  assert.equal(turns.at(-1)!.model, 'haiku');
  assert.equal(turns.at(-1)!.effort, 'low');
});

test('cancelling the job stops the turn', async () => {
  const end = await chatTurn('p', {key: chat.GENERAL, chat: 'webchat3', text: 'algo largo'}, job('44', {}), following([], 150));
  assert.equal(end.stopped, true);
  assert.equal(chat.turnOf(chat.GENERAL, 'webchat3'), null);
});

test("a video that isn't in the project is an error, before any turn", async () => {
  const n = turns.length;
  await assert.rejects(chatTurn('p', {key: 'no-existe', chat: 'x1', text: 'hola'}, job('45', {}), following([])), /ya no está/);
  assert.equal(turns.length, n);
});
