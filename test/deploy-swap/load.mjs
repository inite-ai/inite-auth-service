// Constant-rate load for the swap reproduction (run.sh). Every request is
// scheduled by the clock, not by the previous answer, so a slow or refused
// answer does not lower the rate. Writes one JSON summary on SIGTERM/SIGINT.
//
//   TARGETS='[{"name":"api","url":"https://127.0.0.1:18443/health","host":"auth-api.inite.ai","rps":50}]'
//   OUT=summary.json node load.mjs
import http from 'node:http';
import https from 'node:https';
import { writeFileSync } from 'node:fs';

const targets = JSON.parse(process.env.TARGETS);
// SPREAD_CLIENTS=1: each request names one of ~760 documentation addresses as
// its client, the way requests of many users arrive through the CDN, so that
// a per-caller rate limit in the app is not what the run measures.
const spread = process.env.SPREAD_CLIENTS === '1';
const nets = ['192.0.2', '198.51.100', '203.0.113'];
const client = () =>
  `${nets[Math.floor(Math.random() * 3)]}.${1 + Math.floor(Math.random() * 254)}`;
const stats = {};
const failures = [];
const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 64 }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 64, rejectUnauthorized: false }),
};

function fire(t) {
  const s = stats[t.name];
  const url = new URL(t.url);
  const lib = url.protocol === 'https:' ? https : http;
  // keepAlive:false opens a connection (and resolves the name) per request,
  // the way a caller with no pooled connection meets the service.
  const agent = t.keepAlive === false ? false : agents[url.protocol];
  s.sent += 1;
  const req = lib.request(
    url,
    {
      method: t.method || 'GET',
      agent,
      rejectUnauthorized: false,
      servername: t.host,
      headers: {
        ...(t.host ? { host: t.host } : {}),
        ...(spread ? { 'x-forwarded-for': client() } : {}),
      },
      timeout: 10_000,
    },
    (res) => {
      res.resume();
      res.on('end', () => {
        const code = String(res.statusCode);
        s.status[code] = (s.status[code] || 0) + 1;
        if (res.statusCode >= 400 && !(t.allow || []).includes(res.statusCode)) note(t, code);
      });
      res.on('error', (e) => fail(t, e));
    },
  );
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', (e) => fail(t, e));
  req.end();
}

function fail(t, e) {
  const key = e.code || e.message;
  stats[t.name].errors[key] = (stats[t.name].errors[key] || 0) + 1;
  note(t, key);
}

function note(t, what) {
  if (failures.length < 200) failures.push({ at: new Date().toISOString(), target: t.name, what });
}

const timers = [];
// `allow`: statuses of a target that are an answer of the app, not a failure
// of the deploy (429: one caller, the app's own rate limit).
const allowed = Object.fromEntries(targets.map((t) => [t.name, t.allow]));
for (const t of targets) {
  stats[t.name] = { sent: 0, status: {}, errors: {} };
  timers.push(setInterval(() => fire(t), 1000 / (t.rps || 50)));
}

function done() {
  timers.forEach(clearInterval);
  // Let the answers in flight land before counting.
  setTimeout(() => {
    const summary = {};
    for (const [name, s] of Object.entries(stats)) {
      const fine = (c) => c < '400' || (allowed[name] || []).includes(Number(c));
      const ok = Object.entries(s.status)
        .filter(([c]) => fine(c))
        .reduce((n, [, v]) => n + v, 0);
      const answered = Object.values(s.status).reduce((n, v) => n + v, 0);
      const errors = Object.values(s.errors).reduce((n, v) => n + v, 0);
      summary[name] = {
        sent: s.sent,
        ok,
        failed: answered - ok + errors,
        status: s.status,
        errors: s.errors,
      };
    }
    const out = JSON.stringify({ summary, firstFailures: failures.slice(0, 20) }, null, 2);
    if (process.env.OUT) writeFileSync(process.env.OUT, out);
    console.log(out);
    process.exit(0);
  }, 1500);
}
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    done();
  });
}
