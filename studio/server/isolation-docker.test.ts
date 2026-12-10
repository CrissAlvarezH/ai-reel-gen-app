// The real container (isolation.ts with REEL_STUDIO_ISOLATION=docker): the runner image runs Claude Code, sees only
// its job's project and the shared files, can't read this computer's secrets nor another user's project, has no root
// powers left, reaches the internet but not the local network, and renders a carousel made for the test. Needs docker
// and the image (studio/scripts/build-runner-image.sh), so it runs only with REEL_STUDIO_DOCKER_TEST=1:
//   REEL_STUDIO_DOCKER_TEST=1 node --test server/isolation-docker.test.ts
// REEL_STUDIO_DOCKER_TEST_DIR: where its workspace goes, a folder docker's machine can mount (colima and Docker Desktop
// share the home folder, not /tmp); the system's temp folder by default. No agent turn, voice or scraper: nothing spent.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const ON = process.env.REEL_STUDIO_DOCKER_TEST === '1';
const base = process.env.REEL_STUDIO_DOCKER_TEST_DIR || os.tmpdir();
const root = ON ? fs.realpathSync(fs.mkdtempSync(path.join(base, 'reel-docker-'))) : '';
if (ON) process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));

const write = (p: string, s: string) => (fs.mkdirSync(path.dirname(p), {recursive: true}), fs.writeFileSync(p, s));
const PROJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const repo = path.resolve(import.meta.dirname, '../..');
const job = (id: string) => ({id, projectId: PROJECT, ownerId: 7, type: 'carousel.render' as const, params: {}});

let isolation: typeof import('./isolation.ts');
let workspace: typeof import('./workspace.ts');
let carousel: typeof import('./carousel.ts');
let project = '';
if (ON) {
  process.env.REEL_STUDIO_WORKSPACE = root;
  process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
  process.env.REEL_STUDIO_MOTOR = '1';
  process.env.REEL_STUDIO_MOTOR_TOKEN = 'credencial-del-motor';
  process.env.REEL_STUDIO_ISOLATION = 'docker';
  // What the motor's workspace has besides the job's project: the app's files, its secrets, another user's project.
  for (const d of ['tools', 'template', 'carousel-template', 'styles', '.claude']) fs.cpSync(path.join(repo, d === '.claude' ? '.claude/skills/carousel' : d), path.join(root, d === '.claude' ? '.claude/skills/carousel' : d), {recursive: true});
  write(path.join(root, '.env'), 'ELEVENLABS_API_KEY=secreto-del-motor\n');
  write(path.join(root, 'users/9/projects/ajeno/ideas.json'), '{"secreto": "de otro usuario"}');
  workspace = await import('./workspace.ts');
  isolation = await import('./isolation.ts');
  carousel = await import('./carousel.ts');
  workspace.placeProject(PROJECT, 7);
  project = workspace.projectDir(PROJECT);
  write(path.join(project, 'project.json'), JSON.stringify({name: 'Prueba', created: 1}));
  // A one-slide carousel from the app's template.
  const dir = path.join(project, 'videos', 'prueba');
  fs.cpSync(path.join(root, 'carousel-template'), dir, {recursive: true});
  write(path.join(dir, 'kind.txt'), 'carousel\n');
  write(path.join(dir, 'carousel.json'), JSON.stringify({width: 1080, height: 1350, slides: [{id: 'portada', title: 'Portada', text: 'Hola desde el contenedor'}]}));
  write(path.join(dir, 'src/slides/portada.tsx'), `import React from 'react';\nimport {AbsoluteFill} from 'remotion';\nimport type {SlideProps} from '../lib';\nexport default function Portada({text}: SlideProps) {\n  return <AbsoluteFill style={{background: '#123', color: '#fff', fontSize: 80, padding: 120}}>{text}</AbsoluteFill>;\n}\n`);
}

// Run something in the job's container; its output and exit code.
function inJob(cls: 'agent' | 'render', command: string, args: string[], cwd = root) {
  return isolation.runIsolated(job(`prueba-${cls}`), PROJECT, {ELEVENLABS_API_KEY: 'sk-del-trabajo'}, () => {
    const p = isolation.spawnIsolated(cls, command, args, {cwd});
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.stdin.end();
    return new Promise<{out: string; code: number | null}>((resolve) => p.on('close', (code) => resolve({out, code})));
  });
}

test('the runner is ready: docker, the image and the jobs network', {skip: !ON}, async () => {
  assert.equal(await isolation.prepareRunner(), true);
});

test('Claude Code runs in the container', {skip: !ON}, async () => {
  const r = await inJob('agent', 'claude', ['--version']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Claude Code/);
});

test("the container sees only its project, can't change the shared files, and isn't root", {skip: !ON}, async () => {
  const sh = [
    'set -u',
    'echo uid=$(id -u)',
    'echo caps=$(grep CapEff /proc/self/status | tr -d "[:space:]")',
    `cat ${root}/.env >/dev/null 2>&1 && echo env=leida || echo env=no`,
    `ls ${root}/users/9 >/dev/null 2>&1 && echo otro=visto || echo otro=no`,
    `touch ${root}/tools/x 2>/dev/null && echo tools=escrito || echo tools=no`,
    `touch ${project}/escrito && echo proyecto=si || echo proyecto=no`,
    'echo clave=$ELEVENLABS_API_KEY',
    'iptables -A OUTPUT -j ACCEPT 2>/dev/null && echo red=abierta || echo red=cerrada',
    `test -x ${root}/.venv/bin/python && echo venv=si || echo venv=no`,
  ].join('\n');
  const r = await inJob('agent', 'bash', ['-c', sh]);
  assert.equal(r.code, 0, r.out);
  const said = Object.fromEntries(r.out.trim().split('\n').map((l) => l.split('=')));
  assert.notEqual(said.uid, '0');
  assert.equal(said.caps, 'CapEff:0000000000000000', 'no capability left');
  assert.equal(said.env, 'no', "this computer's .env isn't there");
  assert.equal(said.otro, 'no', "another user's project isn't there");
  assert.equal(said.tools, 'no', 'the shared files are read-only');
  assert.equal(said.proyecto, 'si', 'its project is writable');
  assert.ok(fs.existsSync(path.join(project, 'escrito')), 'and what it writes is here');
  assert.equal(said.clave, 'sk-del-trabajo', "its owner's key, from the environment");
  assert.equal(said.red, 'cerrada', "it can't open the network again");
  assert.equal(said.venv, 'si', "the image's Python as the workspace's .venv");
});

test('the internet answers; this computer and the local network do not', {skip: !ON}, async () => {
  // A server on every interface of this computer: reachable from here, never from the container.
  const server = http.createServer((_q, s) => s.end('aqui')).listen(0, '0.0.0.0');
  after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as {port: number}).port;
  const targets = [...isolation.hostAddresses().map((a) => a.replace(/\/32$/, '')), 'host.docker.internal', 'host.lima.internal', 'gateway'];
  const sh = [
    'gw=$(awk \'$2=="00000000"{h=$3; printf "%d.%d.%d.%d", "0x" substr(h,7,2), "0x" substr(h,5,2), "0x" substr(h,3,2), "0x" substr(h,1,2)}\' /proc/net/route)',
    `for t in ${targets.join(' ')}; do [ "$t" = gateway ] && t=$gw; curl -s -m 4 -o /dev/null http://$t:${port}/ && echo "abierto $t" || echo "cerrado $t"; done`,
    'curl -s -m 15 -o /dev/null -w "%{http_code}" https://registry.npmjs.org/ && echo " internet"',
  ].join('\n');
  const r = await inJob('agent', 'bash', ['-c', sh]);
  assert.doesNotMatch(r.out, /abierto/, r.out);
  assert.equal(r.out.match(/cerrado/g)?.length, targets.length, r.out);
  assert.equal(await fetch(`http://127.0.0.1:${port}/`).then((x) => x.text()), 'aqui', 'from here it answers');
  assert.match(r.out, /200 internet/, r.out);
});

test('a carousel renders in its container, dependencies and all', {skip: !ON, timeout: 20 * 60_000}, async () => {
  const r = await isolation.runIsolated(job('prueba-render'), PROJECT, {}, () =>
    new Promise<{ok: boolean; version?: string; error?: string}>((resolve) => workspace.withProject(PROJECT, () => carousel.render('prueba', 'prueba en contenedor', resolve))),
  );
  assert.equal(r.ok, true, r.error ?? '');
  assert.equal(r.version, 'v1');
  const png = path.join(project, 'videos', 'prueba', 'out', 'v1', '01.png');
  assert.ok(fs.statSync(png).size > 1000);
  // No container of the test is left.
  const left = () => execFileSync('docker', ['ps', '-aq', '--filter', `label=${isolation.LABEL}`]).toString().trim();
  for (let i = 0; i < 25 && left(); i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(left(), '');
});
