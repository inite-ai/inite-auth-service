import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { closeDb, db } from './support/db';
import { RESOURCE_SERVER } from './support/env';
import {
  authorize,
  exchangeCode,
  pkce,
  REDIRECT_URI,
  registerPublicClient,
  signedInPerson,
  unique,
} from './support/flows';
import { claims, Visitor } from './support/http';

const TOKEN = '/v1/oauth/token';
const INTROSPECT = '/v1/oauth/introspect';
const MODE = 'INTROSPECTION_CALLER_RULE_MODE';
const EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const SECRET = randomBytes(24).toString('hex');
/** Longer than the settings snapshot lives (common/settings/app-settings.store.ts). */
const SNAPSHOT_MS = 32_000;

/**
 * RFC 7662 over HTTP: which of the tokens this server signs a resource server
 * is told are active, what the answer names as the client, and the caller
 * rule in both of its modes.
 */
describe('POST /oauth/introspect', () => {
  const visitor = new Visitor();
  /** The resource server of RESOURCE_SERVER: a URL on its own origin is its redirect URI. */
  const resourceServer = `e2e-rs-${unique()}`;
  /** A confidential client no token here names. */
  const stranger = `e2e-stranger-${unique()}`;
  const machine = `inite-e2e-machine-${unique()}`;
  const product = `inite-e2e${unique()}`;
  let appClient: string;
  let userId: string;
  const tokens: Record<'session' | 'access' | 'id' | 'client' | 'delegated' | 'demo', string> = {
    session: '',
    access: '',
    id: '',
    client: '',
    delegated: '',
    demo: '',
  };

  const confidential = async (clientId: string, over: Record<string, unknown> = {}) =>
    db().oAuthClient.create({
      data: {
        clientId,
        clientSecretHash: await bcrypt.hash(SECRET, 4),
        name: `E2E ${clientId}`,
        redirectUris: [],
        allowedScopes: ['openid', 'profile'],
        ...over,
      },
    });

  const grant = async (form: Record<string, string>): Promise<string> => {
    const res = await visitor.post(TOKEN, { form: { client_secret: SECRET, ...form } });
    if (res.status !== 200) throw new Error(`${form.grant_type}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.access_token as string;
  };

  const introspect = async (token: string, caller: string) => {
    const res = await new Visitor().post(INTROSPECT, {
      form: { token, client_id: caller, client_secret: SECRET },
    });
    expect(res.status).toBeLessThan(300);
    return res.body as Record<string, unknown>;
  };

  const setMode = async (value: string | null) => {
    if (value === null) await db().appSetting.deleteMany({ where: { key: MODE } });
    else {
      await db().appSetting.upsert({
        where: { key: MODE },
        create: { key: MODE, value },
        update: { value },
      });
    }
    await new Promise((r) => setTimeout(r, SNAPSHOT_MS));
    // The first read after the snapshot went stale starts the reload.
    await introspect('nothing', stranger);
    await new Promise((r) => setTimeout(r, 500));
  };

  beforeAll(async () => {
    await confidential(resourceServer, { redirectUris: [`${RESOURCE_SERVER}/callback`] });
    await confidential(stranger);
    await confidential(machine, {
      allowedGrants: ['client_credentials', EXCHANGE],
      firstParty: true,
    });
    await confidential(product, { redirectUris: [REDIRECT_URI], firstParty: true });

    const person = await signedInPerson(visitor);
    tokens.session = person.accessToken;
    appClient = await registerPublicClient(visitor);
    const proof = pkce();
    const { code, last } = await authorize(visitor, appClient, proof);
    if (!code) throw new Error(`authorize: ${last.status} ${JSON.stringify(last.body)}`);
    const pair = await exchangeCode(visitor, { clientId: appClient, code, verifier: proof.verifier });
    if (pair.status !== 200) throw new Error(`token: ${pair.status} ${JSON.stringify(pair.body)}`);
    tokens.access = pair.body.access_token as string;
    tokens.id = pair.body.id_token as string;
    userId = claims(tokens.access).userId as string;

    tokens.client = await grant({ grant_type: 'client_credentials', client_id: machine, scope: 'profile' });
    tokens.delegated = await grant({
      grant_type: EXCHANGE,
      client_id: machine,
      subject_token: tokens.client,
      subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    });
    tokens.demo = await grant({
      grant_type: EXCHANGE,
      client_id: product,
      subject_token_type: 'urn:inite:params:oauth:token-type:demo-persona',
      subject_token: 'demo:owner',
    });
  }, 60_000);

  afterAll(async () => {
    await db().appSetting.deleteMany({ where: { key: MODE } });
    await closeDb();
  });

  it('the tokens under test are what they are meant to be', () => {
    expect(claims(tokens.session).token_use).toBe('session');
    expect(claims(tokens.access)).toMatchObject({ client_id: appClient, aud: RESOURCE_SERVER });
    expect(claims(tokens.id).aud).toBe(appClient);
    expect(claims(tokens.client).token_use).toBe('client');
    expect(claims(tokens.delegated).token_use).toBe('exchange');
    expect(claims(tokens.demo).demo).toBe(true);
  });

  it("a person's access token: active for its resource server; client_id is the client, aud the audience", async () => {
    const answer = await introspect(tokens.access, resourceServer);
    expect(answer).toMatchObject({
      active: true,
      client_id: appClient,
      aud: RESOURCE_SERVER,
      sub: claims(tokens.access).sub,
      token_type: 'Bearer',
    });
    expect(answer.client_id).not.toBe(answer.aud);
  });

  it("a client's own token and an exchanged token: active for the client they were issued to", async () => {
    expect(await introspect(tokens.client, machine)).toMatchObject({ active: true, client_id: machine });
    expect(await introspect(tokens.delegated, machine)).toMatchObject({ active: true, client_id: machine });
  });

  it.each(['session', 'id', 'demo'] as const)('a %s token is never active', async (kind) => {
    for (const caller of [resourceServer, stranger, machine, product]) {
      expect(await introspect(tokens[kind], caller)).toEqual({ active: false });
    }
  });

  it('an access token of a disabled account is inactive', async () => {
    const other = new Visitor();
    const person = await signedInPerson(other);
    const client = await registerPublicClient(other);
    const proof = pkce();
    const { code } = await authorize(other, client, proof);
    const pair = await exchangeCode(other, { clientId: client, code: code!, verifier: proof.verifier });
    const token = pair.body.access_token as string;
    expect(await introspect(token, resourceServer)).toMatchObject({ active: true });
    await db().user.update({ where: { email: person.email }, data: { disabledAt: new Date() } });
    expect(await introspect(token, resourceServer)).toEqual({ active: false });
  });

  it('observe (the default): a client the token does not name is answered, and the mismatch is recorded', async () => {
    expect(await introspect(tokens.access, stranger)).toMatchObject({ active: true, client_id: appClient });
    await new Promise((r) => setTimeout(r, 300));
    const recorded = await db().securityEvent.findFirst({
      where: { event: 'token.introspected', actorClientId: stranger, clientId: appClient },
      orderBy: { ts: 'desc' },
    });
    expect(recorded).toMatchObject({
      outcome: 'success',
      actorKind: 'machine',
      subjectUserId: userId,
      audience: RESOURCE_SERVER,
      details: {
        result: 'active',
        verdict: 'active_caller_mismatch',
        issuedKind: 'access',
        issuedTo: appClient,
        callerClientId: stranger,
        audienceMatch: false,
        clientMatch: false,
        mode: 'observe',
      },
    });
    const matched = await db().securityEvent.findFirst({
      where: { event: 'token.introspected', actorClientId: resourceServer, clientId: appClient },
    });
    expect(matched?.details).toMatchObject({ verdict: 'active', audienceMatch: true });
  });

  it('enforce: the same client is told the token is inactive; the ones the token names are answered', async () => {
    await setMode('enforce');
    expect(await introspect(tokens.access, stranger)).toEqual({ active: false });
    expect(await introspect(tokens.client, stranger)).toEqual({ active: false });
    expect(await introspect(tokens.access, resourceServer)).toMatchObject({ active: true, client_id: appClient });
    expect(await introspect(tokens.client, machine)).toMatchObject({ active: true });
    await new Promise((r) => setTimeout(r, 300));
    const refused = await db().securityEvent.findFirst({
      where: { event: 'token.introspected', actorClientId: stranger, clientId: appClient },
      orderBy: { ts: 'desc' },
    });
    expect(refused?.details).toMatchObject({ result: 'inactive', verdict: 'caller_mismatch', mode: 'enforce' });
  }, 90_000);
});
