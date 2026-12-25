import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * The verifier the app asks about a challenge token, for the suite: the app
 * runs with the Turnstile challenge ON for every door (TURNSTILE_MODE=all)
 * and TURNSTILE_VERIFY_URL pointing here, so no test reaches Cloudflare and
 * every sign-up and sign-in of the suite goes through the real guard.
 *
 * It answers in the shape of Cloudflare's siteverify, from the token alone:
 *   e2e.<action>.<random>   solved on the suite's hostname for that action
 *   e2e-down.<random>       the verifier is failing (HTTP 500)
 * and anything else as an unknown token. A wrong secret is refused as
 * Cloudflare refuses it.
 */
export const CHALLENGE_SITE_KEY = 'e2e-site-key';
// A dummy for one test run on loopback; not a key of any widget.
export const CHALLENGE_SECRET_KEY = 'e2e-challenge-secret';
export const CHALLENGE_HOSTNAME = 'login.e2e.test';

function answer(form: URLSearchParams): { status: number; body: Record<string, unknown> } {
  if (form.get('secret') !== CHALLENGE_SECRET_KEY) {
    return { status: 200, body: { success: false, 'error-codes': ['invalid-input-secret'] } };
  }
  const token = form.get('response') ?? '';
  if (token.startsWith('e2e-down.')) return { status: 500, body: {} };
  const solved = /^e2e\.([a-z_]+)\.[\w-]+$/.exec(token);
  if (!solved) {
    return { status: 200, body: { success: false, 'error-codes': ['invalid-input-response'] } };
  }
  return {
    status: 200,
    body: { success: true, hostname: CHALLENGE_HOSTNAME, action: solved[1], 'error-codes': [] },
  };
}

export async function startChallengeStub(): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
    req.on('end', () => {
      const { status, body } = answer(new URLSearchParams(raw));
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/siteverify`, server };
}
