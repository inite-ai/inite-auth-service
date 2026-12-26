import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { requestContext } from '../../common/request-context';
import type { Resolve } from '../../common/safe-fetch';
import {
  FetchBudget,
  METADATA_USER_AGENT,
  MetadataDocumentFetcher,
} from '../client-metadata-fetch';
import { MetadataDocumentError } from '../client-metadata-document';

/**
 * How a client metadata document is read off the network. Anyone can name
 * any URL as a client_id, so each property here is a refusal that must hold:
 * what is sent, where a request may go, how much is read, and how often.
 */

const dns =
  (table: Record<string, string>): Resolve =>
  (hostname) =>
    table[hostname]
      ? Promise.resolve([{ address: table[hostname], family: 4 } as LookupAddress])
      : Promise.reject(new Error(`ENOTFOUND ${hostname}`));

const listen = (server: net.Server) =>
  new Promise<number>((r) =>
    server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)),
  );
const close = (server: http.Server | net.Server) =>
  new Promise<void>((r) => {
    if ('closeAllConnections' in server) server.closeAllConnections();
    server.close(() => r());
  });

describe('reading a client metadata document', () => {
  let server: http.Server;
  let port: number;
  let seen: http.IncomingHttpHeaders[];
  let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  const json = (res: http.ServerResponse, body: unknown) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen.push(req.headers);
      answer(req, res);
    });
    port = await listen(server);
  });
  afterAll(() => close(server));
  beforeEach(() => {
    seen = [];
    answer = (_req, res) => json(res, { client_id: 'x' });
  });

  // Plain http and an allowed private name only because the stand-in host is local.
  const local = (over: object = {}) => ({
    requireHttps: false,
    ports: [port],
    allowPrivateHosts: ['client.test'],
    resolve: dns({ 'client.test': '127.0.0.1' }),
    ...over,
  });
  const url = (path = '/client.json') => `http://client.test:${port}${path}`;
  const reason = (r: string) => expect.objectContaining({ reason: r });

  it('sends a fixed User-Agent and nothing of ours: no cookie, no credential', async () => {
    await new MetadataDocumentFetcher({ fetchOptions: local() }).fetch(url(), true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.['user-agent']).toBe(METADATA_USER_AGENT);
    expect(seen[0]?.['user-agent']).not.toMatch(/inite/i);
    expect(seen[0]?.accept).toBe('application/json');
    expect(seen[0]?.cookie).toBeUndefined();
    expect(seen[0]?.authorization).toBeUndefined();
    expect(seen[0]?.['proxy-authorization']).toBeUndefined();
  });

  describe('where a request may go (the defaults, nothing overridden)', () => {
    const lookups = jest.fn(
      dns({ 'app.example.com': '93.184.216.34', 'inside.example.com': '10.0.0.5' }),
    );
    const fetcher = () => new MetadataDocumentFetcher({ fetchOptions: { resolve: lookups } });
    beforeEach(() => lookups.mockClear());

    it.each([
      ['plain http', 'http://app.example.com/client.json', /only https/],
      ['a port that is not 443', 'https://app.example.com:8443/client.json', /port 8443/],
      ['port 80 under https', 'https://app.example.com:80/client.json', /port 80/],
      ['credentials in the URL', 'https://user:pw@app.example.com/client.json', /credentials/],
      ['the metadata address', 'https://169.254.169.254/latest/meta-data/', /not a public address/],
      ['a loopback literal', 'https://127.0.0.1/client.json', /not a public address/],
      ['an IPv6 loopback literal', 'https://[::1]/client.json', /not a public address/],
      ['an internal name', 'https://db.internal/client.json', /internal name/],
    ])('%s is refused before any lookup', async (_what, target, message) => {
      await expect(fetcher().fetch(target, true)).rejects.toThrow(message);
      await expect(fetcher().fetch(target, true)).rejects.toEqual(reason('document_unreachable'));
      expect(lookups).not.toHaveBeenCalled();
    });

    it('a name that resolves to a private address is refused on the socket that would connect', async () => {
      await expect(fetcher().fetch('https://inside.example.com/client.json', true)).rejects.toThrow(
        /non-public address/,
      );
      expect(lookups).toHaveBeenCalledWith('inside.example.com');
    });
  });

  describe('what is read', () => {
    it('a redirect is not followed, also to the same host', async () => {
      answer = (req, res) => {
        if (req.url === '/moved.json') {
          res.writeHead(302, { location: '/client.json' });
          res.end();
        } else json(res, {});
      };
      const fetcher = new MetadataDocumentFetcher({ fetchOptions: local() });
      await expect(fetcher.fetch(url('/moved.json'), true)).rejects.toThrow(/redirects/);
      expect(seen).toHaveLength(1);
    });

    it('more than 16 KiB is cut, with or without a Content-Length', async () => {
      const big = JSON.stringify({ pad: 'x'.repeat(64 * 1024) });
      answer = (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(big);
      };
      const fetcher = new MetadataDocumentFetcher({ fetchOptions: local() });
      await expect(fetcher.fetch(url(), true)).rejects.toThrow(/over 16384 bytes/);
      answer = (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.write(big.slice(0, 20_000));
        res.write(big.slice(20_000));
        res.end();
      };
      await expect(fetcher.fetch(url('/chunked.json'), true)).rejects.toThrow(/over 16384 bytes/);
    });

    it('a host that does not answer in time is given up on', async () => {
      answer = () => undefined;
      const fetcher = new MetadataDocumentFetcher({ fetchOptions: local({ timeoutMs: 150 }) });
      await expect(fetcher.fetch(url(), true)).rejects.toThrow(/no answer in 150 ms/);
    });

    it.each([
      [
        'no Content-Type',
        (res: http.ServerResponse) => res.end('{"client_id":"x"}'),
        /not served as JSON/,
      ],
      [
        'a Content-Type that is not JSON',
        (res: http.ServerResponse) => {
          res.setHeader('content-type', 'text/html');
          res.end('{"client_id":"x"}');
        },
        /expected JSON/,
      ],
      [
        'a body that is not JSON',
        (res: http.ServerResponse) => {
          res.setHeader('content-type', 'application/json');
          res.end('<html>');
        },
        /not JSON/,
      ],
      ['a JSON array', (res: http.ServerResponse) => json(res, []), /not a JSON object/],
      [
        'a status that is not 200',
        (res: http.ServerResponse) => {
          res.statusCode = 404;
          json(res, {});
        },
        /HTTP 404/,
      ],
    ])('%s is refused', async (_what, respond, message) => {
      answer = (_req, res) => respond(res);
      await expect(
        new MetadataDocumentFetcher({ fetchOptions: local() }).fetch(url(), true),
      ).rejects.toThrow(message);
    });
  });

  describe('how often', () => {
    const from = <T>(ip: string, fn: () => Promise<T>) =>
      requestContext.run({ requestId: 'r', ip }, fn);

    it('one source reads the documents of a few new clients a minute, and no more', async () => {
      const fetcher = new MetadataDocumentFetcher({
        fetchOptions: local(),
        limits: { perSource: 2, overall: 100, windowMs: 60_000 },
      });
      await from('198.51.100.7', () => fetcher.fetch(url('/a.json'), true));
      await from('198.51.100.7', () => fetcher.fetch(url('/b.json'), true));
      await expect(from('198.51.100.7', () => fetcher.fetch(url('/c.json'), true))).rejects.toEqual(
        reason('rate_limited'),
      );
      expect(seen).toHaveLength(2);
      // Another source is not held by the first one's spending.
      await from('198.51.100.8', () => fetcher.fetch(url('/c.json'), true));
      expect(seen).toHaveLength(3);
    });

    it('all sources together are bounded as well', async () => {
      const fetcher = new MetadataDocumentFetcher({
        fetchOptions: local(),
        limits: { perSource: 10, overall: 2, windowMs: 60_000 },
      });
      await from('198.51.100.1', () => fetcher.fetch(url('/a.json'), true));
      await from('198.51.100.2', () => fetcher.fetch(url('/b.json'), true));
      await expect(from('198.51.100.3', () => fetcher.fetch(url('/c.json'), true))).rejects.toThrow(
        MetadataDocumentError,
      );
      expect(seen).toHaveLength(2);
    });

    it('re-reading the document of a client that has a row is not counted, and being over a bound is not kept as what the URL answered', async () => {
      const fetcher = new MetadataDocumentFetcher({
        fetchOptions: local(),
        limits: { perSource: 1, overall: 1, windowMs: 60_000 },
      });
      await fetcher.fetch(url('/a.json'), true);
      await expect(fetcher.fetch(url('/b.json'), true)).rejects.toEqual(reason('rate_limited'));
      // Nothing was fetched and nothing is kept: the next read goes out.
      await fetcher.fetch(url('/b.json'), false);
      expect(seen).toHaveLength(2);
    });

    it('the window starts over', () => {
      const budget = new FetchBudget({ perSource: 1, overall: 5, windowMs: 1000 });
      expect(budget.take('a', 0)).toBe(true);
      expect(budget.take('a', 500)).toBe(false);
      expect(budget.take('a', 1000)).toBe(true);
    });

    describe('the re-fetch limit (draft §6.2)', () => {
      afterEach(() => jest.useRealTimers());

      it('a URL that failed is not fetched again inside a minute, and is fetched after it', async () => {
        answer = (_req, res) => {
          res.statusCode = 500;
          res.end();
        };
        const fetcher = new MetadataDocumentFetcher({ fetchOptions: local() });
        const first = await fetcher.fetch(url(), true).catch((e: MetadataDocumentError) => e);
        expect(first).toEqual(reason('document_unreachable'));
        await expect(fetcher.fetch(url(), true)).rejects.toBe(first);
        await expect(fetcher.fetch(url(), false)).rejects.toBe(first);
        expect(seen).toHaveLength(1);

        // The failure is not what the URL is: the next fetch after the minute is made, and its answer stands.
        answer = (_req, res) => {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ client_id: url() }));
        };
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'] });
        jest.setSystemTime(Date.now() + 59_000);
        await expect(fetcher.fetch(url(), true)).rejects.toBe(first);
        jest.setSystemTime(Date.now() + 2_000);
        await expect(fetcher.fetch(url(), true)).resolves.toMatchObject({ body: { client_id: url() } });
        expect(seen).toHaveLength(2);
      });

      it('repeated asking does not move the minute: it is counted from the fetch', async () => {
        answer = (_req, res) => {
          res.statusCode = 404;
          res.end();
        };
        const fetcher = new MetadataDocumentFetcher({ fetchOptions: local() });
        await expect(fetcher.fetch(url(), true)).rejects.toThrow(MetadataDocumentError);
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'] });
        const start = Date.now();
        for (const at of [20_000, 40_000, 59_000]) {
          jest.setSystemTime(start + at);
          await expect(fetcher.fetch(url(), true)).rejects.toThrow(MetadataDocumentError);
        }
        expect(seen).toHaveLength(1);
        jest.setSystemTime(start + 61_000);
        await expect(fetcher.fetch(url(), true)).rejects.toThrow(MetadataDocumentError);
        expect(seen).toHaveLength(2);
      });

      it('a URL that answered is not fetched again inside the minute either', async () => {
        const fetcher = new MetadataDocumentFetcher({ fetchOptions: local() });
        const first = await fetcher.fetch(url(), true);
        await expect(fetcher.fetch(url(), false)).resolves.toBe(first);
        expect(seen).toHaveLength(1);
      });
    });
  });

  describe('through a relay (CLIENT_ID_METADATA_FETCH_PROXY_URL)', () => {
    let relay: http.Server;
    let relayPort: number;
    let tunnels: Array<{ target: string; auth: string | undefined }>;

    beforeAll(async () => {
      relay = http.createServer((_req, res) => res.writeHead(405).end());
      relay.on('connect', (req, socket) => {
        tunnels.push({ target: req.url ?? '', auth: req.headers['proxy-authorization'] });
        const [host, p] = (req.url ?? '').split(':');
        const upstream = net.connect(Number(p), host, () => {
          socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          upstream.pipe(socket);
          socket.pipe(upstream);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
      });
      relayPort = await listen(relay);
    });
    afterAll(() => close(relay));
    beforeEach(() => {
      tunnels = [];
    });

    it('the request leaves through the relay, which is asked for the checked address and never the name', async () => {
      const fetcher = new MetadataDocumentFetcher({
        fetchOptions: local(),
        proxyUrl: () => `http://127.0.0.1:${relayPort}`,
      });
      const doc = await fetcher.fetch(url(), true);
      expect(doc.body).toEqual({ client_id: 'x' });
      expect(tunnels).toEqual([{ target: `127.0.0.1:${port}`, auth: undefined }]);
      // The far end is told the name it was asked under, and gets the same fixed headers.
      expect(seen[0]?.host).toBe(`client.test:${port}`);
      expect(seen[0]?.['user-agent']).toBe(METADATA_USER_AGENT);
      expect(seen[0]?.['proxy-authorization']).toBeUndefined();
    });

    it('credentials of the relay go to the relay only', async () => {
      const fetcher = new MetadataDocumentFetcher({
        fetchOptions: local(),
        proxyUrl: () => `http://relay:s3cret@127.0.0.1:${relayPort}`,
      });
      await fetcher.fetch(url(), true);
      expect(tunnels[0]?.auth).toBe(`Basic ${Buffer.from('relay:s3cret').toString('base64')}`);
      expect(JSON.stringify(seen[0])).not.toContain('s3cret');
    });

    it('a name that resolves to a private address is refused here: the relay is never asked', async () => {
      const fetcher = new MetadataDocumentFetcher({
        fetchOptions: local({ allowPrivateHosts: [] }),
        proxyUrl: () => `http://127.0.0.1:${relayPort}`,
      });
      await expect(fetcher.fetch(url(), true)).rejects.toThrow(/non-public address/);
      expect(tunnels).toHaveLength(0);
      expect(seen).toHaveLength(0);
    });

    it('a relay that cannot be used fails the fetch: nothing goes out directly', async () => {
      const dead = net.createServer((s) => s.destroy());
      const deadPort = await listen(dead);
      try {
        for (const proxy of [
          `http://127.0.0.1:${deadPort}`,
          'socks5://127.0.0.1:1080',
          'not a url',
        ]) {
          const fetcher = new MetadataDocumentFetcher({
            fetchOptions: local(),
            proxyUrl: () => proxy,
          });
          const refused = await fetcher.fetch(url(), true).catch((e: MetadataDocumentError) => e);
          expect(refused).toEqual(reason('document_unreachable'));
          // The caller is not told about the relay.
          expect((refused as Error).message).toBe(
            'the client metadata document could not be fetched',
          );
        }
        expect(seen).toHaveLength(0);
      } finally {
        await close(dead);
      }
    });

    it('a relay that refuses the tunnel fails the fetch', async () => {
      const refusing = http.createServer();
      refusing.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
      const refusingPort = await listen(refusing);
      try {
        const fetcher = new MetadataDocumentFetcher({
          fetchOptions: local(),
          proxyUrl: () => `http://127.0.0.1:${refusingPort}`,
        });
        await expect(fetcher.fetch(url(), true)).rejects.toEqual(reason('document_unreachable'));
        expect(seen).toHaveLength(0);
      } finally {
        await close(refusing);
      }
    });
  });
});
