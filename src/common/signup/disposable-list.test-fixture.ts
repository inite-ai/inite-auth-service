import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { safeFetch } from '../safe-fetch';
import type { SourceFetch } from './disposable-list-source';

/** What a stub source answers next, and what it was asked. */
export interface SourceStub {
  /** The URL to configure: https, as the setting requires. Requests to it reach the stub. */
  url: string;
  requests: Array<{ headers: IncomingMessage['headers'] }>;
  /** The next answers: a body is served 200 with `etag`; a number is that status; 'hang' never answers. */
  answer: { body?: string; status?: number; etag?: string; hang?: boolean };
  /** `safeFetch` with https://<stub host>/… carried to the stub over loopback HTTP, and nothing anywhere else. */
  fetchImpl: SourceFetch;
  close(): Promise<void>;
}

const STUB_HOST = 'lists.stub.test';

/**
 * A local HTTP server standing in for a source of disposable e-mail domains.
 * The service only asks https URLs on public addresses; the `fetchImpl`
 * returned here is the service's own `safeFetch` with that one request
 * carried to the loopback server, so the request and the answer are real
 * HTTP (headers, ETag, 304, a body cut off by the cap, a timeout) and no
 * test reaches the network.
 */
export async function startSourceStub(path = '/disposable.conf'): Promise<SourceStub> {
  const requests: SourceStub['requests'] = [];
  const stub = { answer: {} as SourceStub['answer'] };
  const server: Server = createServer((req, res) => {
    requests.push({ headers: req.headers });
    const { body, status, etag, hang } = stub.answer;
    if (hang) return;
    if (etag && req.headers['if-none-match'] === etag) {
      res.writeHead(304).end();
      return;
    }
    res.writeHead(status ?? 200, { 'content-type': 'text/plain', ...(etag ? { etag } : {}) });
    res.end(body ?? '');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const fetchImpl: SourceFetch = (input, options = {}) => {
    const url = new URL(String(input));
    if (url.host !== STUB_HOST) throw new TypeError(`the test asked ${url.host}: not the stub`);
    return safeFetch(`http://127.0.0.1:${port}${url.pathname}`, {
      ...options,
      requireHttps: false,
      ports: [port],
      allowPrivateHosts: ['127.0.0.1'],
    });
  };
  return {
    url: `https://${STUB_HOST}${path}`,
    requests,
    get answer() {
      return stub.answer;
    },
    set answer(next) {
      stub.answer = next;
    },
    fetchImpl,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/** The `signup_domain_lists` table over a Map, with the calls DisposableListService makes. */
export function fakeListTable() {
  const rows = new Map<string, Record<string, unknown>>();
  const pick = (row: Record<string, unknown>, select?: Record<string, boolean>) =>
    select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key] ?? null])) : row;
  const blank = { domains: '', domainCount: 0, hash: '', etag: null };
  return {
    rows,
    signupDomainList: {
      findMany: async (
        args: { where?: { sourceUrl?: { in?: string[] } }; select?: Record<string, boolean> } = {},
      ) =>
        [...rows.values()]
          .filter(
            (row) =>
              !args.where?.sourceUrl?.in ||
              args.where.sourceUrl.in.includes(row.sourceUrl as string),
          )
          .map((row) => pick(row, args.select)),
      upsert: async (args: {
        where: { sourceUrl: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const held = rows.get(args.where.sourceUrl);
        rows.set(
          args.where.sourceUrl,
          held ? { ...held, ...args.update } : { ...blank, ...args.create },
        );
      },
      deleteMany: async (args: { where: { sourceUrl: { notIn: string[] } } }) => {
        for (const source of [...rows.keys()])
          if (!args.where.sourceUrl.notIn.includes(source)) rows.delete(source);
      },
    },
  };
}

/** The lock in Redis over a Set; `held` can be set to play another instance. */
export function fakeLock() {
  const keys = new Set<string>();
  return {
    keys,
    setIfAbsent: async (key: string) => (keys.has(key) ? false : (keys.add(key), true)),
    del: async (key: string) => void keys.delete(key),
  };
}
