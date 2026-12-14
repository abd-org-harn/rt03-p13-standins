// RT-03 P13 (stand-in, not AWS): cold pull + start of P1's engine image, then the first answer.
// Based on P1's docker/measure.mjs (work/tests/p1-engine/docker/measure.mjs): same `check` calls (token + DPoP,
// Postgres, Cedar, diary line), same "first 200" definition, same short warm series. Fake data only.
// Per run: remove the local image -> pull (cold: no cached layers) -> start -> poll POST /check until the first 200
// -> RSS -> 250 repeats + 300 new plans (1 caller, keep-alive) -> stop.
//   MODE=docker  IMAGE=<ref>  DOCKER_NET=<net> PGHOST_ENGINE=<host> PGPORT_ENGINE=<port>   (Actions runner, real Docker)
//   MODE=rootfs  REGISTRY=ghcr.io REPO=<owner/name> REF=<tag> ROOTFS_DIR=<dir>              (Codespace: no Docker, no root)
// Needs PGPASSWORD (engine_app) in the environment; it is passed on by name only, never printed.
// Usage: node coldstart.mjs <out.json>
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import { readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { issueIdentities, dpopProof, DATA, HERE, request, sleep, stats } from './lib.mjs';

const OUT = process.argv[2];
const MODE = process.env.MODE;
const N = Number(process.env.N_RUNS ?? 8);
const PULL = process.env.PULL !== '0';
const HPORT = Number(process.env.HPORT ?? 18496);
const REC = (process.env.WORK ?? HERE) + '/token-records.json';
const NAME = 'rt03add-p13-engine-run';
const origin = `http://127.0.0.1:${HPORT}`;
const PLANS = JSON.parse(readFileSync(DATA + 'requests.json', 'utf8')).map((r) => ({ ...r, task: `LL-TSK-${r.agent.replace(/[^0-9]/g, '')}` }));
const docker = (args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const now = () => process.hrtime.bigint();
const since = (t) => Number(process.hrtime.bigint() - t) / 1e6;
const load = () => ({ at: new Date().toISOString(), loadavg: os.loadavg().map((x) => +x.toFixed(2)) });

function pull() {
  if (MODE === 'docker') {
    spawnSync('docker', ['rmi', '-f', process.env.IMAGE], { stdio: 'ignore' });
    const left = docker(['images', '-q', process.env.IMAGE]);
    if (left) throw new Error('image still present before pull');
    const t = now();
    const r = spawnSync('docker', ['pull', '-q', process.env.IMAGE], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('docker pull failed: ' + r.stderr);
    return { pull_ms: +since(t).toFixed(1), detail: r.stdout.trim() };
  }
  rmSync(process.env.ROOTFS_DIR, { recursive: true, force: true });
  const t = now();
  const r = spawnSync('node', [HERE + 'ocipull.mjs', process.env.REGISTRY, process.env.REPO, process.env.REF, process.env.ROOTFS_DIR], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ocipull failed: ' + r.stderr);
  return { pull_ms: +since(t).toFixed(1), detail: JSON.parse(r.stdout) };
}

function start() {
  if (MODE === 'docker') {
    const r = spawnSync('docker', ['run', '--rm', '-d', '--name', NAME, '--label', 'rt03add=p13-standins', '--network', process.env.DOCKER_NET,
      '-p', `127.0.0.1:${HPORT}:18490`, '-v', `${REC}:/run/token-records.json:ro`, '-e', 'TOKEN_RECORDS=/run/token-records.json',
      '-e', 'TOKEN_CHECK=engine', '-e', `PUBLIC_URL=${origin}`, '-e', 'CACHE=on', '-e', `PGHOST=${process.env.PGHOST_ENGINE}`,
      '-e', `PGPORT=${process.env.PGPORT_ENGINE}`, '-e', 'PGUSER=engine_app', '-e', 'PGDATABASE=nodegate', '-e', 'PGPASSWORD', process.env.IMAGE], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('docker run failed: ' + r.stderr);
    return { stop: () => docker(['stop', NAME]), rss: () => docker(['exec', NAME, 'sh', '-c', 'grep -E "VmRSS|VmHWM" /proc/1/status']).replace(/\s+/g, ' ') };
  }
  // No container runtime in the Codespace: run the image's entrypoint from the pulled rootfs with the image's own
  // loader and libraries (glibc of the image, not of the Codespace).
  const R = process.env.ROOTFS_DIR + '/rootfs';
  const ch = spawn(`${R}/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2`, ['--library-path', `${R}/usr/lib/x86_64-linux-gnu`, `${R}/usr/local/bin/ng-engine`], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { PATH: '/usr/bin:/bin', DATA_DIR: `${R}/data`, ENGINE_BIND: '127.0.0.1', ENGINE_PORT: String(HPORT), TOKEN_RECORDS: REC, TOKEN_CHECK: 'engine',
      PUBLIC_URL: origin, CACHE: 'on', PGHOST: process.env.PGHOST_ENGINE, PGPORT: process.env.PGPORT_ENGINE, PGUSER: 'engine_app', PGDATABASE: 'nodegate', PGPASSWORD: process.env.PGPASSWORD } });
  let err = ''; ch.stderr.on('data', (c) => { err += c; });
  return { stop: () => new Promise((res) => { ch.on('exit', res); ch.kill('SIGTERM'); }), rss: () => readFileSync(`/proc/${ch.pid}/status`, 'utf8').split('\n').filter((l) => /VmRSS|VmHWM/.test(l)).join(' ').replace(/\s+/g, ' '), err: () => err };
}

const result = { label: 'stand-in, not AWS', mode: MODE, image: MODE === 'docker' ? process.env.IMAGE : `${process.env.REGISTRY}/${process.env.REPO}:${process.env.REF}`,
  host: { cpus: os.cpus().length, cpu_model: (os.cpus()[0] || {}).model, mem_gb: +(os.totalmem() / 2 ** 30).toFixed(1), kernel: os.release(), node: process.version },
  load_start: load(), runs: [] };
const allRep = []; const allMiss = [];
mkdirSync(process.env.WORK ?? HERE, { recursive: true });
for (let i = 0; i < N; i++) {
  const ids = issueIdentities(REC);
  const keys = Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, createPrivateKey({ key: v.privJwk, format: 'jwk' })]));
  const q = PLANS[i];
  const body = JSON.stringify({ task: q.task, files: q.files });
  const p = PULL ? pull() : null;
  const t0 = now();
  const proc = start();
  const startReturned = since(t0);
  let first = null; let firstReq = null; let tries = 0; let last = null;
  while (first === null) {
    const id = ids[q.agent];
    const r = await request({ port: HPORT, path: '/check', body, agent: false, headers: { authorization: 'DPoP ' + id.token, dpop: dpopProof(id, 'POST', origin + '/check', keys[q.agent]) } });
    tries++; last = r.status;
    if (r.status === 200) { first = since(t0); firstReq = r.ms; }
    else if (tries > 4000) throw new Error(`no 200 (last ${last}) ${proc.err ? proc.err().slice(0, 300) : ''}`);
    else await sleep(5);
  }
  await sleep(300);
  const rss = proc.rss();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const rep = []; const miss = [];
  for (let j = 0; j < 600; j++) {
    const pl = j < 300 ? q : PLANS[300 + i * 300 + (j - 300)];
    const id = ids[pl.agent];
    const r = await request({ port: HPORT, path: '/check', body: JSON.stringify({ task: pl.task, files: pl.files }), agent, headers: { authorization: 'DPoP ' + id.token, dpop: dpopProof(id, 'POST', origin + '/check', keys[pl.agent]) } });
    if (r.status !== 200) throw new Error('warm status ' + r.status);
    if (j >= 50 && j < 300) rep.push(r.ms); else if (j >= 300) miss.push(r.ms);
  }
  agent.destroy();
  allRep.push(...rep); allMiss.push(...miss);
  await proc.stop();
  const run = { pull_ms: p && p.pull_ms, pull_detail: p && p.detail, start_returned_ms: +startReturned.toFixed(1), start_to_first_200_ms: +first.toFixed(1),
    first_request_ms: +firstReq.toFixed(1), pull_plus_start_to_first_200_ms: p ? +(p.pull_ms + first).toFixed(1) : null, tries, rss, repeat: stats(rep), miss_new_plans: stats(miss), load: load() };
  result.runs.push(run);
  console.log(i, JSON.stringify({ pull_ms: run.pull_ms, start_to_first_200_ms: run.start_to_first_200_ms, first_request_ms: run.first_request_ms, rss, miss_p50: run.miss_new_plans.p50_ms }));
  await sleep(500);
}
const col = (k) => result.runs.map((r) => r[k]).filter((x) => typeof x === 'number');
result.summary = {
  pull: stats(col('pull_ms')), start_to_first_200: stats(col('start_to_first_200_ms')), first_request: stats(col('first_request_ms')),
  pull_plus_start_to_first_200: stats(col('pull_plus_start_to_first_200_ms')), start_returned: stats(col('start_returned_ms')),
  new_plan_check_pooled: stats(allMiss), repeat_check_pooled: stats(allRep),
};
result.load_end = load();
writeFileSync(OUT, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result.summary));
