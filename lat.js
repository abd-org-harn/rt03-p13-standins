'use strict';
// P13 (stand-in, not AWS): Q10's GitHub REST call set, run from any place with ONE installation token that the
// caller passes in. Same calls as work/tests/q10/rest-latency.js (13-call read path, sequential and in 3 parallel
// waves, then check-run POSTs) and work/tests/q10/rest-keepalive.js (4 GETs on one kept-alive connection).
// No App key here: the token is minted (and later revoked) on the Mac by tokrun.js.
// The token is read from env P13_TOKEN or from the first line of stdin; it is never printed or written.
// The output keeps labels, statuses, sizes and times only (no URLs of the private test repo).
// Usage: node lat.js <place> <rounds> <posts> <keepalive_rounds> <out.json>
const fs = require('node:fs');
const os = require('node:os');
const dns = require('node:dns');
const https = require('node:https');
const { performance } = require('node:perf_hooks');

const REPO = 'abd-org-harn/rt03-t5-perf';
const PR = 1;
const BRANCH = 't5-late-fee';
const [place, rounds = '20', posts = '5', kaRounds = '10', out] = process.argv.slice(2);
if (!place || !out) { console.error('usage: node lat.js <place> <rounds> <posts> <keepalive_rounds> <out.json>'); process.exit(2); }

async function readToken() {
  if (process.env.P13_TOKEN) { const t = process.env.P13_TOKEN; delete process.env.P13_TOKEN; return t.trim(); }
  let buf = '';
  for await (const chunk of process.stdin) { buf += chunk; if (buf.includes('\n')) break; }
  process.stdin.destroy();
  return buf.split('\n')[0].trim();
}

const H = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'abd-harn-rt03-test' };
let TOKEN = null;
async function call(label, method, url, payload) {
  const t0 = performance.now();
  const r = await fetch(`https://api.github.com${url}`, { method, headers: { ...H, Authorization: `token ${TOKEN}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) }, body: payload ? JSON.stringify(payload) : undefined });
  const text = await r.text();
  const ms = performance.now() - t0;
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { label, method, status: r.status, ms: +ms.toFixed(1), bytes: text.length, remaining: r.headers.get('x-ratelimit-remaining'), json };
}
const strip = (c) => { const { json, ...rest } = c; return rest; };

async function readPath(mode) {
  const t0 = performance.now();
  const calls = [];
  const pr = await call('pulls', 'GET', `/repos/${REPO}/pulls/${PR}`); calls.push(pr);
  if (pr.status !== 200) throw new Error(`pulls HTTP ${pr.status}`);
  const sha = pr.json.head.sha;
  const indep = [
    ['files', `/repos/${REPO}/pulls/${PR}/files?per_page=100`],
    ['commits', `/repos/${REPO}/pulls/${PR}/commits?per_page=100`],
    ['activity', `/repos/${REPO}/activity?ref=refs/heads/${BRANCH}&per_page=100`],
    ['rules', `/repos/${REPO}/rules/branches/main`],
    ['protection', `/repos/${REPO}/branches/main/protection`],
    ['config', `/repos/${REPO}/contents/nodegate.yml?ref=main`],
    ['tree', `/repos/${REPO}/git/trees/${sha}?recursive=1`],
    ['check-runs', `/repos/${REPO}/commits/${sha}/check-runs?per_page=100`],
    ['status', `/repos/${REPO}/commits/${sha}/status`],
  ];
  let mid;
  if (mode === 'parallel') mid = await Promise.all(indep.map(([l, u]) => call(l, 'GET', u)));
  else { mid = []; for (const [l, u] of indep) mid.push(await call(l, 'GET', u)); }
  calls.push(...mid);
  const files = mid[0].json.map((f) => f.filename);
  const fu = files.map((p) => ['content', `/repos/${REPO}/contents/${encodeURI(p)}?ref=${sha}`]);
  let last;
  if (mode === 'parallel') last = await Promise.all(fu.map(([l, u]) => call(l, 'GET', u)));
  else { last = []; for (const [l, u] of fu) last.push(await call(l, 'GET', u)); }
  calls.push(...last);
  return { mode, total_ms: +(performance.now() - t0).toFixed(1), n: calls.length, sha, calls: calls.map(strip) };
}

// Q10's nearest-rank percentile.
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.max(0, Math.ceil(p * s.length) - 1)]; };
const st = (a) => (a.length ? { n: a.length, min: Math.min(...a), p50: pct(a, 0.5), p95: pct(a, 0.95), max: Math.max(...a) } : { n: 0 });

// New TLS connection timings to api.github.com (like Q10's curl): unauthenticated GET /.
function newConn() {
  return new Promise((resolve) => {
    const t0 = performance.now(); let tl = null, tc = null, tt = null, tf = null;
    const r = https.request({ host: 'api.github.com', path: '/', method: 'GET', agent: false, headers: { 'User-Agent': 'abd-harn-rt03-test', Accept: 'application/vnd.github+json' } }, (res) => {
      tf = performance.now(); res.resume();
      res.on('end', () => resolve({ status: res.statusCode, dns_ms: tl && +(tl - t0).toFixed(1), tcp_connect_ms: tc && +(tc - t0).toFixed(1), tls_done_ms: tt && +(tt - t0).toFixed(1), first_byte_ms: +(tf - t0).toFixed(1), total_ms: +(performance.now() - t0).toFixed(1), remote: r.socket && r.socket.remoteAddress }));
    });
    r.on('socket', (s) => { s.once('lookup', () => { tl = performance.now(); }); s.once('connect', () => { tc = performance.now(); }); s.once('secureConnect', () => { tt = performance.now(); }); });
    r.on('error', (e) => resolve({ error: e.code || e.message }));
    r.end();
  });
}

// Q10 rest-keepalive.js: one kept-alive socket, socket reuse recorded per call.
const kaAgent = new https.Agent({ keepAlive: true, maxSockets: 1 });
function kaReq(url, auth) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const r = https.request({ host: 'api.github.com', path: url, method: 'GET', agent: kaAgent, headers: { ...H, ...(auth ? { Authorization: auth } : {}) } }, (res) => {
      const tFirst = performance.now(); res.resume();
      res.on('end', () => resolve({ status: res.statusCode, reused: r.reusedSocket, total_ms: +(performance.now() - t0).toFixed(1), first_byte_ms: +(tFirst - t0).toFixed(1) }));
    });
    r.on('error', reject); r.end();
  });
}

async function imds() {
  if (process.env.P13_IMDS !== '1') return null;
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 2000);
    const r = await fetch('http://169.254.169.254/metadata/instance/compute?api-version=2021-02-01', { headers: { Metadata: 'true' }, signal: ac.signal });
    clearTimeout(t);
    const j = await r.json();
    return { location: j.location, vmSize: j.vmSize };
  } catch (e) { return { error: e.name }; }
}

(async () => {
  TOKEN = await readToken();
  if (!/^ghs_[A-Za-z0-9_.-]{20,}$/.test(TOKEN)) throw new Error(`no installation token on stdin or in P13_TOKEN (length ${TOKEN.length}, prefix ok ${TOKEN.startsWith('ghs_')}, other chars ${JSON.stringify([...new Set(TOKEN.replace(/[A-Za-z0-9]/g, ''))].join(''))})`);
  const started = new Date().toISOString();
  const env = { place, hostname_kind: os.hostname().slice(0, 12), platform: `${os.platform()} ${os.release()}`, arch: os.arch(), cpus: os.cpus().length,
    cpu_model: (os.cpus()[0] || {}).model, mem_gb: +(os.totalmem() / 2 ** 30).toFixed(1), node: process.version, loadavg_start: os.loadavg().map((x) => +x.toFixed(2)),
    api_github_com_ips: (await dns.promises.lookup('api.github.com', { all: true })).map((a) => a.address), imds: await imds() };
  const rtt = []; for (let i = 0; i < 5; i++) rtt.push(await newConn());
  const warm = await call('warm-up (first call, new TLS connection)', 'GET', `/repos/${REPO}`);
  const runs = [];
  for (let i = 0; i < +rounds; i++) { runs.push(await readPath('sequential')); runs.push(await readPath('parallel')); }
  const fullSha = runs[0].sha;
  const postCalls = [];
  for (let i = 0; i < +posts; i++) {
    postCalls.push(strip(await call('check-run POST (completed)', 'POST', `/repos/${REPO}/check-runs`, {
      name: 'p13-latency-probe', head_sha: fullSha, status: 'completed', conclusion: 'neutral',
      output: { title: `P13 stand-in latency probe (${place})`, summary: 'RT-03 P13 stand-in (not AWS) test of check-run POST latency. No meaning.' },
    })));
  }
  const kaUrls = [`/repos/${REPO}/pulls/1`, `/repos/${REPO}/pulls/1/files?per_page=100`, `/repos/${REPO}/contents/nodegate.yml?ref=main`, '/zen'];
  const kaLabel = { [kaUrls[0]]: 'pulls/1', [kaUrls[1]]: 'pulls/1/files', [kaUrls[2]]: 'contents/nodegate.yml', '/zen': 'zen (unauthenticated)' };
  const ka = [];
  for (let i = 0; i < +kaRounds; i++) for (const u of kaUrls) ka.push({ round: i, url: kaLabel[u], ...(await kaReq(u, u === '/zen' ? undefined : `token ${TOKEN}`)) });
  kaAgent.destroy();
  TOKEN = null;
  for (const r of runs) for (const c of r.calls) delete c.url;
  const seqRuns = runs.filter((r) => r.mode === 'sequential');
  const labels = [...new Set(seqRuns[0].calls.map((c) => c.label))];
  const perLabel = Object.fromEntries(labels.map((l) => [l, st(seqRuns.flatMap((r) => r.calls.filter((c) => c.label === l).map((c) => c.ms)))]));
  const perLabelPar = Object.fromEntries(labels.map((l) => [l, st(runs.filter((r) => r.mode === 'parallel').flatMap((r) => r.calls.filter((c) => c.label === l).map((c) => c.ms)))]));
  const kaWarm = ka.filter((c) => c.reused);
  const summary = {
    label: 'stand-in, not AWS', started, finished: new Date().toISOString(), env: { ...env, loadavg_end: os.loadavg().map((x) => +x.toFixed(2)) }, rounds: +rounds,
    new_connection_to_api_github_com: { calls: rtt, tcp_connect_ms: st(rtt.filter((x) => x.tcp_connect_ms).map((x) => +(x.tcp_connect_ms - (x.dns_ms || 0)).toFixed(1))), tls_handshake_ms: st(rtt.filter((x) => x.tls_done_ms).map((x) => +(x.tls_done_ms - x.tcp_connect_ms).toFixed(1))) },
    warm_up: strip(warm), read_path_calls: runs[0].n,
    sequential_total_ms: st(seqRuns.map((r) => r.total_ms)),
    parallel_total_ms: st(runs.filter((r) => r.mode === 'parallel').map((r) => r.total_ms)),
    per_call_ms_sequential: st(seqRuns.flatMap((r) => r.calls.map((c) => c.ms))),
    per_label_ms_sequential: perLabel, per_label_ms_parallel: perLabelPar,
    check_run_post_ms: { ...st(postCalls.map((c) => c.ms)), statuses: postCalls.map((c) => c.status) },
    keepalive: { reused_calls: kaWarm.length, new_connection_calls: ka.length - kaWarm.length, warm_by_url_ms: Object.fromEntries(Object.values(kaLabel).map((u) => [u, st(kaWarm.filter((c) => c.url === u).map((c) => c.total_ms))])), zen_statuses: [...new Set(ka.filter((c) => c.url.startsWith('zen')).map((c) => c.status))] },
    statuses_seen: [...new Set(runs.flatMap((r) => r.calls.map((c) => `${c.label}:${c.status}`)))],
    ratelimit_remaining_end: runs[runs.length - 1].calls.slice(-1)[0].remaining,
  };
  for (const r of runs) delete r.sha;
  fs.writeFileSync(out, JSON.stringify({ summary, runs, postCalls, keepalive_calls: ka }, null, 1));
  console.log(JSON.stringify({ place, per_call_ms_sequential: summary.per_call_ms_sequential, sequential_total_ms: summary.sequential_total_ms, parallel_total_ms: summary.parallel_total_ms, check_run_post_ms: summary.check_run_post_ms, tcp_connect_ms: summary.new_connection_to_api_github_com.tcp_connect_ms, statuses_seen: summary.statuses_seen }));
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
