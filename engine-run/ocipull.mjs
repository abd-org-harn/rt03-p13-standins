// RT-03 P13 (stand-in, not AWS): pull an image from a registry with no container runtime, as `docker pull` does it:
// anonymous bearer token, manifest (index -> linux/amd64), config, layers downloaded 3 at a time (Docker's default)
// and each layer extracted in order as soon as it and the one before are ready. Every blob is checked against its
// sha256 digest. Used in the Codespace, which has no Docker and no root. Node built-ins + the system `tar`.
// Usage: node ocipull.mjs <registry> <repo> <tag|digest> <outdir>      e.g. ghcr.io abd-org-harn/rt03add-p13-engine p1-a10a3bf3 /tmp/p13/img
// Prints one JSON line of timings. <outdir>/rootfs is the unpacked image; <outdir>/config.json its config.
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, writeFileSync, rmSync, unlinkSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const [registry, repo, ref, outdir] = process.argv.slice(2);
if (!outdir) { console.error('usage: node ocipull.mjs <registry> <repo> <tag|digest> <outdir>'); process.exit(2); }
const host = registry.startsWith('oci:') ? null : registry === 'docker.io' ? 'registry-1.docker.io' : registry;
const ACCEPT = ['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'].join(', ');
const t0 = performance.now();
const ms = (t) => +(t - t0).toFixed(1);
let auth = null;

async function get(path, accept) {
  // registry "oci:<dir>": an OCI layout on disk (e.g. a `docker save` tarball, unpacked). No network: unpack cost only.
  if (registry.startsWith('oci:')) {
    const dir = registry.slice(4);
    let ref2 = path.slice(path.indexOf('/') + 1);
    if (!ref2.startsWith('sha256:')) ref2 = JSON.parse(readFileSync(`${dir}/index.json`, 'utf8')).manifests.find((m) => (m.annotations || {})['org.opencontainers.image.ref.name'] === ref2).digest;
    return new Response(readFileSync(`${dir}/blobs/sha256/${ref2.slice(7)}`));
  }
  const url = `https://${host}/v2/${repo}/${path}`;
  let r = await fetch(url, { headers: { Accept: accept || '*/*', ...(auth ? { Authorization: auth } : {}) } });
  if (r.status === 401 && !auth) {
    const ch = r.headers.get('www-authenticate') || '';
    const p = Object.fromEntries([...ch.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    await r.arrayBuffer();
    const tr = await fetch(`${p.realm}?service=${encodeURIComponent(p.service)}&scope=${encodeURIComponent(p.scope || `repository:${repo}:pull`)}`);
    if (tr.status !== 200) throw new Error(`token endpoint HTTP ${tr.status}`);
    const tj = await tr.json();
    auth = `Bearer ${tj.token || tj.access_token}`;
    timing.auth_done_ms = ms(performance.now());
    r = await fetch(url, { headers: { Accept: accept || '*/*', Authorization: auth } });
  }
  if (r.status !== 200) throw new Error(`${path.split('/')[0]} HTTP ${r.status}`);
  return r;
}
const sha = (buf) => 'sha256:' + createHash('sha256').update(buf).digest('hex');
const timing = {};

const rootfs = `${outdir}/rootfs`;
rmSync(outdir, { recursive: true, force: true });
mkdirSync(rootfs, { recursive: true });
let r = await get(`manifests/${ref}`, ACCEPT);
let body = Buffer.from(await r.arrayBuffer());
let man = JSON.parse(body);
const top = { digest: r.headers.get('docker-content-digest') || sha(body), mediaType: man.mediaType };
if (man.manifests) {
  const m = man.manifests.find((x) => x.platform && x.platform.os === 'linux' && x.platform.architecture === 'amd64');
  if (!m) throw new Error('no linux/amd64 manifest');
  r = await get(`manifests/${m.digest}`, ACCEPT);
  body = Buffer.from(await r.arrayBuffer());
  if (sha(body) !== m.digest) throw new Error('manifest digest mismatch');
  man = JSON.parse(body);
  top.platform_manifest = m.digest;
}
timing.manifest_done_ms = ms(performance.now());
r = await get(`blobs/${man.config.digest}`);
const cfgBuf = Buffer.from(await r.arrayBuffer());
if (sha(cfgBuf) !== man.config.digest) throw new Error('config digest mismatch');
writeFileSync(`${outdir}/config.json`, cfgBuf);
writeFileSync(`${outdir}/manifest.json`, body);
timing.config_done_ms = ms(performance.now());

// Downloads: at most 3 at a time; each resolves when its file is complete and verified.
const layers = man.layers.map((l, i) => ({ ...l, i, file: `${outdir}/layer-${i}.tgz` }));
let active = 0; const queue = [];
const slot = () => (active < 3 ? (active++, Promise.resolve()) : new Promise((res) => queue.push(res)));
const free = () => { const n = queue.shift(); if (n) n(); else active--; };
const dl = layers.map(async (l) => {
  await slot();
  try {
    const s = performance.now();
    const resp = await get(`blobs/${l.digest}`);
    const h = createHash('sha256');
    await pipeline(Readable.fromWeb(resp.body), async function* (src) { for await (const c of src) { h.update(c); yield c; } }, createWriteStream(l.file));
    if ('sha256:' + h.digest('hex') !== l.digest) throw new Error(`layer ${l.i} digest mismatch`);
    l.download_ms = +(performance.now() - s).toFixed(1); l.download_done_ms = ms(performance.now());
  } finally { free(); }
});
let whiteouts = 0; let opaque = 0;
for (const l of layers) {
  await dl[l.i];
  const s = performance.now();
  execFileSync('tar', ['-xzf', l.file, '-C', rootfs, '--no-same-owner'], { stdio: ['ignore', 'ignore', 'pipe'] });
  // Whiteouts (files deleted by this layer): remove the target and the marker. Opaque markers are only counted.
  const wh = execFileSync('find', [rootfs, '-name', '.wh.*'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const w of wh) {
    const base = w.slice(w.lastIndexOf('/') + 1);
    if (base === '.wh..wh..opq') opaque++; else { rmSync(w.slice(0, w.lastIndexOf('/') + 1) + base.slice(4), { recursive: true, force: true }); whiteouts++; }
    rmSync(w, { force: true });
  }
  unlinkSync(l.file);
  l.extract_ms = +(performance.now() - s).toFixed(1); l.extract_done_ms = ms(performance.now());
}
await Promise.all(dl);
const total = ms(performance.now());
console.log(JSON.stringify({ registry, repo, ref, ...top, config: man.config.digest, ...timing,
  layers: layers.map((l) => ({ i: l.i, size: l.size, download_ms: l.download_ms, download_done_ms: l.download_done_ms, extract_ms: l.extract_ms, extract_done_ms: l.extract_done_ms })),
  compressed_bytes: layers.reduce((a, l) => a + l.size, 0), whiteouts, opaque_markers: opaque, total_ms: total }));
