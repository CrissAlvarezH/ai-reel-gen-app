#!/usr/bin/env node
// A stand-in for Claude Code's CLI, for tests and local end-to-end runs: it never calls Anthropic. It answers what the
// studio asks of claude (server/agent.ts): --version, auth status, a one-off answer (-p with --input-format
// stream-json and no tools: naming a video) and a turn (-p --output-format stream-json), which streams like the real
// one: init, text deltas, a tool call and its result, the reply and the result line with its usage.
// FAKE_CLAUDE_DELAY_MS: pause between events (default 300), so a turn lasts long enough to follow or stop it.
// FAKE_CLAUDE_LOG: a file where each call's arguments and prompt are appended (one JSON line each).
import fs from 'node:fs';

const args = process.argv.slice(2);
const delay = Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 300);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

if (args[0] === '--version') {
  console.log('2.1.999 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth') {
  console.log(JSON.stringify({loggedIn: true, authMethod: 'fake'}));
  process.exit(0);
}

let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
await new Promise((r) => process.stdin.on('end', r));
let prompt = stdin;
try {
  const m = JSON.parse(stdin.trim().split('\n')[0]);
  const c = m?.message?.content;
  prompt = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text ?? '').join('\n') : stdin;
} catch {
  /* plain text */
}
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({args, prompt, env: {ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ? 'set' : null, CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN ? 'set' : null}})}\n`);

const model = opt('--model') ?? 'claude-sonnet-5-5';
const session = opt('--resume') ?? `fake-${Date.now().toString(36)}`;
const usage = {[model.startsWith('claude-') ? model : `claude-${model}-5-5`]: {inputTokens: 1200, outputTokens: 300, cacheReadInputTokens: 4000, cacheCreationInputTokens: 500}};

// A one-off answer (no tools): the name of a new video, as server/create.ts asks for it.
if (opt('--tools') === '') {
  const words = prompt.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? ['video'];
  const title = prompt.split(/\s+/).slice(0, 4).join(' ');
  out({type: 'system', subtype: 'init', session_id: session, model});
  out({type: 'result', is_error: false, result: JSON.stringify({title, slug: words.slice(0, 3).join('-')}), modelUsage: usage});
  process.exit(0);
}

// A turn.
const reply = `Recibido: «${prompt.split('\n').pop().slice(0, 120)}». Esto es una respuesta de prueba del agente falso.`;
out({type: 'system', subtype: 'init', session_id: session, model, slash_commands: []});
await sleep(delay);
for (const piece of reply.match(/.{1,24}/g)) {
  out({type: 'stream_event', event: {type: 'content_block_delta', delta: {type: 'text_delta', text: piece}}});
  await sleep(delay / 4);
}
out({type: 'assistant', message: {content: [{type: 'tool_use', id: 'tool-1', name: 'Bash', input: {command: 'ls videos', description: 'Lista los videos'}}]}});
await sleep(delay);
out({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 'tool-1', content: 'nada', is_error: false}]}});
await sleep(delay);
out({type: 'assistant', message: {content: [{type: 'text', text: reply}]}});
out({type: 'result', is_error: false, result: reply, usage: {input_tokens: 1200, output_tokens: 300}, modelUsage: usage});
