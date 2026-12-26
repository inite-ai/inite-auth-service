import { generateKeyPairSync } from 'crypto';
import { signXml } from '@node-saml/node-saml/lib/xml';
import { RedisService } from '../../../common/redis.service';
import { ResolvedSamlConnection } from '../saml-connection.store';

/**
 * A test identity provider: a key made for this run, so no private key is in
 * the repository, and responses signed for whatever request a test started.
 */
const idp = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (key: typeof idp) => ({
  privateKey: key.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  publicKey: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
});

export const IDP_KEY_PEM = pem(idp).publicKey;
export const BASE = 'https://auth.example.com';
export const IDP_ENTITY = 'https://idp.acme.test/entity';

export function connection(over: Partial<ResolvedSamlConnection> = {}): ResolvedSamlConnection {
  return {
    id: 'c1',
    companyId: 'co-1',
    slug: 'acme',
    displayName: 'Acme IdP',
    enabled: true,
    idpEntityId: IDP_ENTITY,
    idpSsoUrl: 'https://idp.acme.test/sso',
    idpCert: IDP_KEY_PEM,
    ...over,
  };
}

export interface ResponseOptions {
  /** The AuthnRequest id answered; omitted for an unsolicited response. */
  inResponseTo?: string;
  assertionId?: string;
  nameId?: string;
  /** `false`: no signature at all. `'stranger'`: signed by a key the connection does not trust. */
  signed?: boolean | 'stranger';
  /** An unsigned assertion for somebody else put in front of the signed one. */
  wrapped?: boolean;
}

function assertion(o: { id: string; nameId: string; inResponseTo?: string }): string {
  const answers = o.inResponseTo ? ` InResponseTo="${o.inResponseTo}"` : '';
  return (
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${o.id}" Version="2.0" IssueInstant="2020-01-01T00:00:00Z">` +
    `<saml:Issuer>${IDP_ENTITY}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${o.nameId}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData Recipient="${BASE}/v1/auth/saml/acme/acs" NotOnOrAfter="2099-01-01T00:00:00Z"${answers}/>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="2020-01-01T00:00:00Z" NotOnOrAfter="2099-01-01T00:00:00Z">` +
    `<saml:AudienceRestriction><saml:Audience>${BASE}/v1/auth/saml/acme/metadata</saml:Audience></saml:AudienceRestriction>` +
    `</saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="2020-01-01T00:00:00Z" SessionIndex="_sess1"><saml:AuthnContext>` +
    `<saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef>` +
    `</saml:AuthnContext></saml:AuthnStatement>` +
    `<saml:AttributeStatement><saml:Attribute Name="displayName"><saml:AttributeValue>Alice Acme</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` +
    `</saml:Assertion>`
  );
}

/** A base64 SAMLResponse as the identity provider would post it to the ACS. */
export function samlResponse(o: ResponseOptions = {}): string {
  const answers = o.inResponseTo ? ` InResponseTo="${o.inResponseTo}"` : '';
  const id = o.assertionId ?? '_assert1';
  const open =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_resp1" Version="2.0" IssueInstant="2020-01-01T00:00:00Z" Destination="${BASE}/v1/auth/saml/acme/acs"${answers}>` +
    `<saml:Issuer>${IDP_ENTITY}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>`;
  const plain = `${open}${assertion({ id, nameId: o.nameId ?? 'alice@acme.test', inResponseTo: o.inResponseTo })}</samlp:Response>`;
  let xml = plain;
  if (o.signed !== false) {
    const key = pem(o.signed === 'stranger' ? stranger : idp);
    xml = signXml(
      plain,
      "//*[local-name(.)='Assertion']",
      { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: 'after' },
      { privateKey: key.privateKey, signatureAlgorithm: 'sha256', digestAlgorithm: 'sha256' },
    );
  }
  if (o.wrapped) {
    const evil = assertion({
      id: '_evil',
      nameId: 'attacker@evil.test',
      inResponseTo: o.inResponseTo,
    });
    xml = xml.replace('</samlp:Status>', `</samlp:Status>${evil}`);
  }
  return Buffer.from(xml).toString('base64');
}

/** The Redis calls the SAML door makes, shared by every service built on it. */
export function sharedRedis(): RedisService {
  const store = new Map<string, string>();
  return {
    set: async (k: string, v: string) => void store.set(k, v),
    get: async (k: string) => store.get(k) ?? null,
    del: async (k: string) => void store.delete(k),
    setIfAbsent: async (k: string, v: string) => (store.has(k) ? false : (store.set(k, v), true)),
  } as unknown as RedisService;
}
