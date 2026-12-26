import { TokenGrantService } from '../token-grant.service';

/**
 * The three grants a person stands behind are redeemed for the client that
 * authenticated at the token endpoint. A client that proves itself with an
 * assertion (RFC 7523) may leave `client_id` out of the body; the grant is
 * still looked up under its own id.
 */
describe('user grants name the authenticated client', () => {
  const tokens = { accessToken: 'a', expiresIn: 60, scope: 'openid', principal: null };
  const client = { clientId: 'assertion-client', allowedScopes: ['openid'] };

  function build() {
    const oauth = {
      exchangeAuthorizationCode: jest.fn(async () => tokens),
      findUserById: jest.fn(async () => ({ id: 'u1' })),
    };
    const issuer = {
      refreshAccessToken: jest.fn(async () => tokens),
      generateTokens: jest.fn(async () => tokens),
    };
    const deviceFlow = {
      pollForApproval: jest.fn(async () => ({ userId: 'u1', scope: 'openid', resource: null })),
    };
    const proof = { honoured: false };
    const dpop = { tokenRequestProof: jest.fn(async () => proof) };
    const grants = new TokenGrantService(
      oauth as never,
      { record: jest.fn(async () => undefined) } as never,
      { tokensIssued: { inc: jest.fn() } } as never,
      dpop as never,
      deviceFlow as never,
      issuer as never,
      {} as never,
      { confirmation: () => undefined, thumbprintFor: () => undefined } as never,
    );
    const input = (body: Record<string, unknown>) =>
      ({
        req: { body, headers: {} },
        body,
        client,
        ctx: { ip: '203.0.113.1', userAgent: 'test' },
      }) as never;
    return { grants, oauth, issuer, deviceFlow, input };
  }

  it('authorization_code', async () => {
    const { grants, oauth, input } = build();
    await grants.grantAuthorizationCode(
      input({ code: 'c', redirect_uri: 'https://rp.example/cb', code_verifier: 'v' }),
    );
    expect(oauth.exchangeAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 'assertion-client' }),
    );
  });

  it('refresh_token', async () => {
    const { grants, issuer, input } = build();
    await grants.grantRefreshToken(input({ refresh_token: 'r' }));
    expect(issuer.refreshAccessToken).toHaveBeenCalledWith('r', 'assertion-client', client, {
      honoured: false,
    });
  });

  it('device_code', async () => {
    const { grants, deviceFlow, issuer, input } = build();
    await grants.grantDeviceCode(input({ device_code: 'd' }));
    expect(deviceFlow.pollForApproval).toHaveBeenCalledWith({
      deviceCode: 'd',
      clientId: 'assertion-client',
    });
    expect(issuer.generateTokens).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 'assertion-client' }),
    );
  });
});
