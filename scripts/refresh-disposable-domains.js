#!/usr/bin/env node
/**
 * Refresh the vendored list of disposable e-mail domains from its upstream.
 *
 *   npm run signup:refresh-disposable-list
 *
 * Upstream: https://github.com/disposable-email-domains/disposable-email-domains
 * (`disposable_email_blocklist.conf`, CC0 1.0 Universal). The file is read at
 * one commit and written to src/common/signup/data/disposable-email-blocklist.json
 * with that commit and the date, so an update is a diff somebody reviews.
 *
 * Run by hand; never by CI or at start-up: the server does not reach the
 * network for this list. Nothing is written when upstream's answer looks
 * wrong (a line that is not a domain, a list far shorter than the one held).
 *
 * After a refresh, read the diff for domains this deployment treats as
 * ordinary mail: SIGNUP_ALLOWED_EMAIL_DOMAINS (Admin → Settings) exempts one.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO = 'disposable-email-domains/disposable-email-domains';
const FILE = 'disposable_email_blocklist.conf';
const TARGET = path.join(
  __dirname,
  '..',
  'src',
  'common',
  'signup',
  'data',
  'disposable-email-blocklist.json',
);
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
/** A refresh that would drop more than this share of the list is refused. */
const MAX_SHRINK = 0.2;

async function get(url, accept) {
  const response = await fetch(url, {
    headers: { accept, 'user-agent': 'disposable-list-refresh' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

function parse(text) {
  const domains = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.trim().toLowerCase();
    if (!line || line.startsWith('#')) continue;
    if (!DOMAIN.test(line)) throw new Error(`not a domain: ${JSON.stringify(line.slice(0, 80))}`);
    domains.add(line);
  }
  return [...domains].sort();
}

function held() {
  try {
    return JSON.parse(fs.readFileSync(TARGET, 'utf8')).domains.length;
  } catch {
    return 0;
  }
}

async function main() {
  const head = await get(`https://api.github.com/repos/${REPO}/commits/main`, 'application/json');
  const { sha, commit } = await head.json();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('no commit to pin the list to');
  const list = await get(`https://raw.githubusercontent.com/${REPO}/${sha}/${FILE}`, 'text/plain');
  const domains = parse(await list.text());

  const before = held();
  if (domains.length < before * (1 - MAX_SHRINK)) {
    throw new Error(`upstream has ${domains.length} domains, the file here ${before}: not written`);
  }

  const body = {
    source: `https://github.com/${REPO}`,
    file: FILE,
    license: 'CC0-1.0',
    commit: sha,
    committed: commit.committer.date,
    snapshot: new Date().toISOString().slice(0, 10),
    domains,
  };
  fs.mkdirSync(path.dirname(TARGET), { recursive: true });
  fs.writeFileSync(TARGET, `${JSON.stringify(body, null, 1)}\n`);
  console.log(`${domains.length} domains at ${sha.slice(0, 12)} (was ${before})`);
}

main().catch((error) => {
  console.error(`refresh failed: ${error.message}`);
  process.exit(1);
});
