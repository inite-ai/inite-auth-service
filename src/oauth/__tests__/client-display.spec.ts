import { metadataDocumentHost } from '../client-id-url';
import { ConsentService } from '../consent.service';
import { onlyLoopbackRedirects } from '../redirect-hosts';

/**
 * What a person is shown of a client that chose its own name and logo
 * (draft-ietf-oauth-client-id-metadata-document §10.6, §10.9): the host its
 * client_id URL is on, a note when it only answers on this device, and no
 * image loaded from a host it chose.
 */
describe('the host of a client_id URL', () => {
  it.each([
    ['https://tools.example/oauth/client.json', 'tools.example'],
    ['https://tools.example:8443/client.json', 'tools.example:8443'],
    ['https://tools.example/', null],
    ['http://tools.example/client.json', null],
    ['dcr_0123', null],
    ['inite-cli', null],
    [null, null],
  ])('%s → %s', (clientId, host) => {
    expect(metadataDocumentHost(clientId)).toBe(host);
  });
});

describe('a client that only answers on this device', () => {
  it.each([
    [['http://127.0.0.1/callback'], true],
    [['http://localhost:8123/cb', 'http://[::1]/cb'], true],
    [['http://127.0.0.1/callback', 'https://app.example/cb'], false],
    [['https://app.example/cb'], false],
    [['https://127.0.0.1.evil.example/cb'], false],
    [['not a url'], false],
    [[], false],
    [null, false],
  ])('%j → %s', (uris, expected) => {
    expect(onlyLoopbackRedirects(uris)).toBe(expected);
  });
});

describe('the applications a person has let in', () => {
  it('lists a logo only for one of the deployment’s own applications', async () => {
    const logoUrl = 'https://cdn.example/logo.png';
    const row = (clientId: string, firstParty: boolean) => ({
      clientId,
      scopes: ['openid'],
      createdAt: new Date(0),
      updatedAt: new Date(0),
      client: { clientId, name: clientId, logoUrl, firstParty },
    });
    const findMany = jest.fn(() =>
      Promise.resolve([
        row('inite-billing', true),
        row('partner-app', false),
        row('https://tools.example/client.json', true),
        row('dcr_0123', true),
      ]),
    );
    const consent = new ConsentService({ oAuthConsent: { findMany } } as never);
    const apps = await consent.list('6f1c1f0e-2d0b-4f6e-9a55-0b8f0f2f6f11');
    expect(apps.map((a) => a.logoUrl)).toEqual([logoUrl, null, null, null]);
  });
});
