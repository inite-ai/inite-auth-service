import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { refusalMark } from '../../common/problem/refusal';
import { problemDocument } from '../../common/problem/problem';
import type { Resolve } from '../../common/safe-fetch';
import type { PrismaService } from '../../prisma/prisma.service';
import { connectSecurityEventSinks, resetSecurityEventSinks } from '../../security-events/emit';
import { ClientMetadataDocuments, type MetadataDocumentPolicy } from '../client-metadata-document';
import { MetadataDocumentFetcher } from '../client-metadata-fetch';
import { metadataRefusal } from '../client-metadata-refusal';
import { authorizeErrorPage } from '../authorize-error-page';

/**
 * A metadata document that cannot be reached is not a document that changed.
 * One more try is made when no answer came; past its cache lifetime the
 * document this process accepted last stands in for a bounded time, and only
 * while its host gives no answer; a client_id nothing is held for is told to
 * try again, not that it is unknown.
 */

const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;

const dns: Resolve = (hostname) =>
  hostname === 'client.test'
    ? Promise.resolve([{ address: '127.0.0.1', family: 4 } as LookupAddress])
    : Promise.reject(new Error(`ENOTFOUND ${hostname}`));

type Answer = (req: http.IncomingMessage, res: http.ServerResponse) => void;

describe('a client metadata document whose host does not answer', () => {
  let server: http.Server;
  let port: number;
  /** The paths asked for, in order. */
  let seen: string[];
  let answer: Answer;

  const json = (res: http.ServerResponse, body: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  /** Never answers: the fetch runs into its timeout. */
  const silence: Answer = () => undefined;
  /** Drops the connection: ECONNRESET on the fetching side. */
  const reset: Answer = (req) => void req.socket.destroy();
  const status =
    (code: number): Answer =>
    (_req, res) => {
      res.statusCode = code;
      res.end();
    };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push(req.url ?? '');
      answer(req, res);
    });
    port = await new Promise<number>((r) =>
      server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)),
    );
  });
  afterAll(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  /** When the test began, on the real clock. */
  let began: number;
  beforeEach(() => {
    seen = [];
    began = Date.now();
  });
  afterEach(() => jest.useRealTimers());

  // Plain http and an allowed private name only because the stand-in host is local.
  const local = {
    requireHttps: false,
    ports: [0],
    allowPrivateHosts: ['client.test'],
    resolve: dns,
    timeoutMs: 150,
  };
  const fetchOptions = () => ({ ...local, ports: [port] });
  const retry = { pauseMs: 10 };
  const url = (path = '/client.json') => `http://client.test:${port}${path}`;
  const document = (path = '/client.json', name = 'Example') => ({
    client_id: url(path),
    client_name: name,
    redirect_uris: ['https://app.example.com/cb'],
  });
  /** Each path serves its own document. */
  const documents: Answer = (req, res) => json(res, document(req.url));
  const reason = (r: string) => expect.objectContaining({ reason: r });
  /** The clock at `ms` after the test began. Only the clock moves: sockets and their timeouts stay real. */
  const later = (ms: number) => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'],
      now: began + ms,
    });
  };

  describe('one more try, and only when no answer came', () => {
    const fetcher = (over: object = {}) =>
      new MetadataDocumentFetcher({ fetchOptions: fetchOptions(), retry, ...over });

    it.each([
      ['a timeout', () => silence],
      ['a dropped connection', () => reset],
    ])('after %s the second try is made, and its answer stands', async (_what, first) => {
      const failing = first();
      answer = (req, res) => (seen.length === 1 ? failing(req, res) : documents(req, res));
      await expect(fetcher().fetch(url(), true)).resolves.toMatchObject({
        body: { client_id: url() },
      });
      expect(seen).toHaveLength(2);
    });

    it('two tries and no more: a host that stays silent is document_unavailable', async () => {
      answer = silence;
      const started = Date.now();
      await expect(fetcher().fetch(url(), true)).rejects.toEqual(reason('document_unavailable'));
      expect(seen).toHaveLength(2);
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it('the second try is not made when the time both tries share is spent', async () => {
      answer = silence;
      await expect(
        fetcher({ retry: { pauseMs: 10, budgetMs: 100 } }).fetch(url(), true),
      ).rejects.toEqual(reason('document_unavailable'));
      expect(seen).toHaveLength(1);
    });

    it.each([
      ['404', status(404), 'document_unreachable'],
      ['403', status(403), 'document_unreachable'],
      ['429', status(429), 'document_unreachable'],
      ['503', status(503), 'document_unavailable'],
      [
        'a redirect',
        ((_req, res) => void res.writeHead(302, { location: '/other.json' }).end()) as Answer,
        'document_unreachable',
      ],
      [
        'a body that is not JSON',
        ((_req, res) =>
          void res.writeHead(200, { 'content-type': 'application/json' }).end('<html>')) as Answer,
        'document_invalid',
      ],
      [
        'a body that is not served as JSON',
        ((_req, res) =>
          void res.writeHead(200, { 'content-type': 'text/html' }).end('{}')) as Answer,
        'document_unreachable',
      ],
    ])('an answer is never asked for twice: %s', async (_what, answered, why) => {
      answer = answered;
      await expect(fetcher().fetch(url(), true)).rejects.toEqual(reason(why));
      expect(seen).toHaveLength(1);
    });

    it('an address that may not be fetched is refused once, and is not "unavailable"', async () => {
      answer = documents;
      const guarded = fetcher({ fetchOptions: { ...fetchOptions(), allowPrivateHosts: [] } });
      await expect(guarded.fetch(url(), true)).rejects.toEqual(reason('document_unreachable'));
      expect(seen).toHaveLength(0);
    });
  });

  describe('the document accepted last stands in', () => {
    let events: Array<{ event: string; reason?: string; details?: Record<string, unknown> }>;
    let update: jest.Mock;
    let stored: Record<string, unknown> | null;
    let policy: MetadataDocumentPolicy & { denied: string[] };

    beforeEach(() => {
      events = [];
      connectSecurityEventSinks({ write: (line) => void events.push(JSON.parse(line)) });
      stored = null;
      update = jest.fn(() => Promise.resolve({}));
      policy = {
        denied: [],
        mode: () => 'open',
        deniedHosts: () => policy.denied,
        allowedHosts: () => [],
        dailyCap: () => 100,
        proxyUrl: () => '',
      };
      answer = documents;
    });
    afterEach(() => resetSecurityEventSinks());

    const registry = () => {
      const oAuthClient = {
        findUnique: jest.fn(() => Promise.resolve(stored)),
        findMany: jest.fn(() => Promise.resolve([])),
        update,
      };
      return new ClientMetadataDocuments({ oAuthClient } as unknown as PrismaService, policy, {
        fetchOptions: fetchOptions(),
        retry,
      });
    };
    const staleEvents = () => events.filter((e) => e.event === 'client.metadata.stale_served');

    it('inside its cache lifetime a document is answered from memory: the host is not asked', async () => {
      const docs = registry();
      const first = await docs.resolve(url());
      answer = silence;
      later(4 * MINUTE);
      await expect(docs.resolve(url())).resolves.toBe(first);
      expect(seen).toHaveLength(1);
      expect(staleEvents()).toHaveLength(0);
    });

    it.each([
      ['does not answer in time', () => silence, 3],
      ['drops the connection', () => reset, 3],
      ['answers 503', () => status(503), 2],
    ])(
      'past its lifetime, when the host %s, the document accepted last is served',
      async (_what, failing, asked) => {
        stored = { metadataDocument: true, tokenEndpointAuthMethod: 'none', suspendedAt: null };
        const docs = registry();
        const first = await docs.resolve(url());
        expect(update).toHaveBeenCalledTimes(1);

        answer = failing();
        later(6 * MINUTE);
        await expect(docs.resolve(url())).resolves.toBe(first);
        expect(seen).toHaveLength(asked);
        // Nothing is written to the row from a document that was not read.
        expect(update).toHaveBeenCalledTimes(1);
        expect(staleEvents()).toEqual([
          expect.objectContaining({
            details: expect.objectContaining({
              host: 'client.test',
              pastSeconds: expect.any(Number),
            }),
          }),
        ]);
        // The event names the host only.
        expect(JSON.stringify(staleEvents())).not.toContain('client.json');

        // Asked again at once: served again, the host is not fetched again inside the minute, one event.
        await expect(docs.resolve(url())).resolves.toBe(first);
        expect(seen).toHaveLength(asked);
        expect(staleEvents()).toHaveLength(1);
      },
    );

    it('the host answering again ends the stand-in: what it serves now is the client', async () => {
      const docs = registry();
      await docs.resolve(url());
      answer = silence;
      later(6 * MINUTE);
      await expect(docs.resolve(url())).resolves.toMatchObject({ name: 'Example' });

      answer = (req, res) => json(res, document(req.url, 'Renamed'));
      later(8 * MINUTE);
      await expect(docs.resolve(url())).resolves.toMatchObject({ name: 'Renamed' });
    });

    it('a valid but different document replaces the old one, which is never served again', async () => {
      const docs = registry();
      await docs.resolve(url());
      answer = (req, res) =>
        json(res, {
          ...document(req.url, 'Renamed'),
          redirect_uris: ['https://other.example.com/cb'],
        });
      later(6 * MINUTE);
      const changed = await docs.resolve(url());
      expect(changed).toMatchObject({
        name: 'Renamed',
        redirectUris: ['https://other.example.com/cb'],
      });
      expect(staleEvents()).toHaveLength(0);

      answer = silence;
      later(12 * MINUTE);
      await expect(docs.resolve(url())).resolves.toBe(changed);
    });

    it.each([
      [
        'a document that is refused',
        ((req, res) =>
          json(res, { ...document(req.url), redirect_uris: ['javascript:alert(1)'] })) as Answer,
        'document_invalid',
      ],
      [
        'a document for another client_id',
        ((_req, res) => json(res, document('/another.json'))) as Answer,
        'document_invalid',
      ],
      [
        'a body that is not JSON',
        ((_req, res) =>
          void res.writeHead(200, { 'content-type': 'application/json' }).end('nope')) as Answer,
        'document_invalid',
      ],
      ['404', status(404), 'document_unreachable'],
      [
        'a redirect',
        ((_req, res) => void res.writeHead(302, { location: '/other.json' }).end()) as Answer,
        'document_unreachable',
      ],
    ])(
      'the old document is not served when the host answers with %s, and not after it either',
      async (_what, answered, why) => {
        const docs = registry();
        await docs.resolve(url());

        answer = answered;
        later(6 * MINUTE);
        await expect(docs.resolve(url())).rejects.toEqual(reason(why));

        // The host going silent afterwards does not bring the older document back.
        answer = silence;
        later(8 * MINUTE);
        await expect(docs.resolve(url())).rejects.toEqual(reason('document_unavailable'));
        expect(staleEvents()).toHaveLength(0);
      },
    );

    it('a client_id nothing is held for is not served: a first read that times out is refused', async () => {
      answer = silence;
      const docs = registry();
      await expect(docs.resolve(url())).rejects.toEqual(reason('document_unavailable'));
      expect(seen).toHaveLength(2);
      expect(staleEvents()).toHaveLength(0);
    });

    it('a stored client this process holds no document of is not served from memory either', async () => {
      stored = { metadataDocument: true, tokenEndpointAuthMethod: 'none', suspendedAt: null };
      answer = silence;
      await expect(registry().resolve(url())).rejects.toEqual(reason('document_unavailable'));
      expect(update).not.toHaveBeenCalled();
    });

    it('what is held is held per client_id URL: one client is never answered with another one’s document', async () => {
      const docs = registry();
      const a = await docs.resolve(url('/a.json'));
      expect(a).toMatchObject({ redirectUris: ['https://app.example.com/cb'] });

      answer = silence;
      later(6 * MINUTE);
      // Same host, other paths, and the same path under a query: none of them is /a.json.
      for (const other of ['/b.json', '/a.json?x=1', '/a.json/', '/A.json']) {
        await expect(docs.resolve(url(other))).rejects.toEqual(reason('document_unavailable'));
      }
      await expect(docs.resolve(url('/a.json'))).resolves.toBe(a);
      expect(staleEvents()).toHaveLength(1);
    });

    it('two clients held at once keep their own documents', async () => {
      answer = (req, res) =>
        json(res, document(req.url, req.url === '/a.json' ? 'Client A' : 'Client B'));
      const docs = registry();
      await docs.resolve(url('/a.json'));
      await docs.resolve(url('/b.json'));
      answer = silence;
      later(6 * MINUTE);
      await expect(docs.resolve(url('/a.json'))).resolves.toMatchObject({ name: 'Client A' });
      await expect(docs.resolve(url('/b.json'))).resolves.toMatchObject({ name: 'Client B' });
    });

    it('the stand-in is bounded: 24 hours past the lifetime the client is refused', async () => {
      const docs = registry();
      await docs.resolve(url());
      answer = silence;
      later(5 * MINUTE + 23 * HOUR);
      await expect(docs.resolve(url())).resolves.toMatchObject({ name: 'Example' });
      later(5 * MINUTE + 24 * HOUR + MINUTE);
      await expect(docs.resolve(url())).rejects.toEqual(reason('document_unavailable'));
    });

    it('a kept document is held to the rules as they are now', async () => {
      const docs = registry();
      await docs.resolve(url());
      answer = silence;

      // A host that was denied since is refused before anything is read or served.
      policy.denied = ['client.test'];
      later(6 * MINUTE);
      await expect(docs.resolve(url())).rejects.toEqual(reason('host_denied'));
      policy.denied = [];

      // A stored client that authenticates with its key is not served a kept public document.
      stored = {
        metadataDocument: true,
        tokenEndpointAuthMethod: 'private_key_jwt',
        suspendedAt: null,
      };
      await expect(docs.resolve(url())).rejects.toEqual(reason('auth_method_downgrade'));

      // A suspended client is its row, kept document or not.
      stored = { metadataDocument: true, tokenEndpointAuthMethod: 'none', suspendedAt: new Date() };
      await expect(docs.resolve(url())).resolves.toBeNull();
      expect(staleEvents()).toHaveLength(0);
    });

    it('serving it is written down at most once every ten minutes per client', async () => {
      const docs = registry();
      await docs.resolve(url());
      answer = silence;
      later(6 * MINUTE);
      await docs.resolve(url());
      later(9 * MINUTE);
      await docs.resolve(url());
      expect(staleEvents()).toHaveLength(1);
      later(17 * MINUTE);
      await docs.resolve(url());
      expect(staleEvents()).toHaveLength(2);
    });

    describe('what the caller is told', () => {
      it('a document that could not be reached: 503 temporarily_unavailable, and the reason says so', async () => {
        answer = silence;
        const err = await registry()
          .resolve(url())
          .catch((e: unknown) => e);
        const refused = metadataRefusal(url(), err);
        expect(refused).toBeInstanceOf(ServiceUnavailableException);
        const thrown = refused as ServiceUnavailableException;
        expect(thrown.getStatus()).toBe(503);
        expect(thrown.getResponse()).toEqual({
          error: 'temporarily_unavailable',
          error_description:
            'The client metadata document is temporarily unavailable; try again shortly',
        });
        // Nothing of the fetch is in the answer: no host, no timing.
        expect(JSON.stringify(thrown.getResponse())).not.toMatch(/client\.test|ms\b/);
        expect(refusalMark(thrown)).toEqual({
          code: 'unavailable',
          reason: 'document_unavailable',
        });
        // Where a route answers problem documents, the code is the catalogue's.
        expect(problemDocument(thrown).body).toMatchObject({
          status: 503,
          code: 'unavailable',
          title: 'Unavailable',
        });
        expect(events.filter((e) => e.event === 'client.metadata.refused')).toEqual([
          expect.objectContaining({
            reason: 'document_unavailable',
            details: expect.objectContaining({ host: 'client.test' }),
          }),
        ]);
      });

      it.each([
        ['404', status(404), 'document_unreachable'],
        [
          'a document that is refused',
          ((req, res) => json(res, { ...document(req.url), client_name: '' })) as Answer,
          'document_invalid',
        ],
      ])('%s stays invalid_client (401), under its own reason', async (_what, answered, why) => {
        answer = answered;
        const err = await registry()
          .resolve(url())
          .catch((e: unknown) => e);
        const refused = metadataRefusal(url(), err);
        expect(refused).toBeInstanceOf(UnauthorizedException);
        expect((refused as UnauthorizedException).message).toMatch(/^Invalid client: /);
        expect(events.filter((e) => e.event === 'client.metadata.refused')).toEqual([
          expect.objectContaining({ reason: why }),
        ]);
      });

      it('the page a person sees says it is temporary, in each language', () => {
        for (const locale of ['en', 'ru', 'es', 'pt'] as const) {
          const page = authorizeErrorPage(locale, 'temporarily_unavailable', 'x');
          expect(page).not.toBe(authorizeErrorPage(locale, 'server_error', 'x'));
        }
        expect(authorizeErrorPage('en', 'temporarily_unavailable', '')).toContain(
          'usually temporary',
        );
      });
    });
  });
});
