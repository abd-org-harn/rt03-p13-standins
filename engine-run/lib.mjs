// RT-03 P13 (stand-in, not AWS). Helpers copied from P1's bench/lib.mjs (work/tests/p1-engine/bench/lib.mjs),
// with the data path changed to ./data. Node built-ins only. Fake data only.
// SECRETS: test access tokens and DPoP private keys are created here, in memory, for each engine start.
// Only SHA-256 hashes of tokens and public-key thumbprints are written (the token-records file, as T3 stores them).
// No token, key or proof is ever printed, logged or written.
import { generateKeyPairSync, randomBytes, createHash, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

export const HERE = fileURLToPath(new URL('.', import.meta.url));
export const DATA = fileURLToPath(new URL('./data/', import.meta.url));
export const sha256b64u = (s) => createHash('sha256').update(s).digest('base64url');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One DPoP-bound access token per agent (T3 MODE=dpop format). Returns in-memory identities; writes records.
export function issueIdentities(recordsFile) {
  const ents = JSON.parse(readFileSync(DATA + 'entities.json', 'utf8'));
  const now = Math.floor(Date.now() / 1000);
  const ids = {}; const recs = [];
  for (const e of ents.filter((x) => x.uid.type === 'Agent')) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const pub = { crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y };
    const jkt = sha256b64u(JSON.stringify(pub));
    const token = 't3at_' + randomBytes(32).toString('base64url');
    const ws = e.attrs.workspace.__entity.id;
    recs.push({ hash: sha256b64u(token), family_id: 'fam_' + randomBytes(6).toString('base64url'), client_id: 'p1-bench-client',
      sub: e.attrs.launchedBy.__entity.id, scope: 'mcp:tools', aud: 'nodegate-check', jkt, iat: now, exp: now + 3600,
      revoked: false, workspace: ws, agent_profile: e.uid.id });
    ids[e.uid.id] = { token, ath: sha256b64u(token), privJwk: privateKey.export({ format: 'jwk' }), pub, header64: null };
  }
  writeFileSync(recordsFile, JSON.stringify(recs));
  return ids;
}

// DPoP proof (RFC 9449, ES256) for one request. Built just before the request; never stored.
export function dpopProof(id, htm, htu, keyObj) {
  if (!id.header64) id.header64 = Buffer.from(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: id.pub })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ jti: randomBytes(16).toString('base64url'), htm, htu, iat: Math.floor(Date.now() / 1000), ath: id.ath })).toString('base64url');
  const input = id.header64 + '.' + payload;
  const sig = sign('sha256', Buffer.from(input), { key: keyObj, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return input + '.' + sig;
}

// Single request with an explicit agent (keep-alive or not). Resolves {status, body, headers, ms}.
export function request({ port, path, body, headers, agent }) {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', agent,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers, ms: Number(process.hrtime.bigint() - t) / 1e6 }));
    });
    req.on('error', (e) => resolve({ status: 0, err: e.code, ms: Number(process.hrtime.bigint() - t) / 1e6 }));
    req.end(body);
  });
}

export function stats(arr) {
  const s = Float64Array.from(arr).sort();
  if (!s.length) return { n: 0 };
  const q = (p) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  const r = (x) => +x.toFixed(3);
  return { n: s.length, min_ms: r(s[0]), p50_ms: r(q(0.5)), p95_ms: r(q(0.95)), p99_ms: r(q(0.99)), max_ms: r(s[s.length - 1]), mean_ms: r(s.reduce((a, b) => a + b, 0) / s.length) };
}
