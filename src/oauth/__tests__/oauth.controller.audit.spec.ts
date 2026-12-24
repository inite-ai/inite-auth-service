import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { OAuthClient } from '@prisma/client';
import { Request } from 'express';
import { TokenController } from '../token.controller';
import { ClientAuthService } from '../client-auth.service';
import { TokenGrantService } from '../token-grant.service';
import { OAuthService } from '../oauth.service';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';
import { OAuthTokenIssuerService } from '../oauth-token-issuer.service';
import { OAuthM2mService } from '../oauth-m2m.service';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { MetricsService } from '../../common/metrics.service';
import { DpopRequestService } from '../dpop-request.service';
import { MtlsService } from '../mtls.service';
import { DeviceFlowService } from '../device-flow.service';

const mockMetrics = () => ({
  tokensIssued: { inc: jest.fn() },
  tokenFailures: { inc: jest.fn() },
  tokenLatency: { startTimer: () => () => undefined },
  authAttempts: { inc: jest.fn() },
  accountLockouts: { inc: jest.fn() },
  auditWriteFailures: { inc: jest.fn() },
});

/**
 * Audit-log write coverage for /oauth/token paths. Stubs the
 * services and asserts the controller emits the right audit event
 * on every success + failure branch. We don't hit Prisma — the
 * audit service itself is mocked.
 */
describe('TokenController /oauth/token — audit log writes', () => {
  let controller: TokenController;
  let oauth: {
    validateClientWithSecret: jest.Mock;
    validateGrantType: jest.Mock;
    exchangeAuthorizationCode: jest.Mock;
    refreshAccessToken: jest.Mock;
    issueClientCredentialsToken: jest.Mock;
  };
  let audit: jest.Mocked<Pick<OAuthAuditService, 'record'>>;

  const m2mClient = {
    clientId: 'smart-chat-brain',
    companyId: 'co_smar_chat',
    allowedGrants: ['client_credentials'],
    allowedScopes: ['brain:read', 'brain:write', 'brain:admin'],
    allowedAudiences: ['brain'],
    active: true,
  } as unknown as OAuthClient;

  const userClient = {
    clientId: 'smart-chat',
    allowedGrants: ['authorization_code', 'refresh_token'],
    allowedScopes: ['openid', 'profile', 'email'],
    active: true,
  } as unknown as OAuthClient;

  beforeEach(() => {
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    oauth = {
      validateClientWithSecret: jest.fn(),
      validateGrantType: jest.fn(),
      exchangeAuthorizationCode: jest.fn(),
      refreshAccessToken: jest.fn(),
      issueClientCredentialsToken: jest.fn(),
    };
    const metrics = mockMetrics() as unknown as MetricsService;
    const dpop = {
      tokenRequestProof: jest.fn().mockResolvedValue({ honoured: true }),
    } as unknown as DpopRequestService;
    const deviceFlow = {
      issue: jest.fn(),
      findByUserCode: jest.fn(),
      approve: jest.fn(),
      deny: jest.fn(),
      pollForApproval: jest.fn(),
    } as unknown as DeviceFlowService;
    // mTLS off in this suite — resolveCertThumbprint returns undefined so the
    // existing shared-secret audit assertions are unaffected.
    const mtls = {
      resolveCertThumbprint: jest.fn().mockReturnValue(undefined),
    } as unknown as MtlsService;
    const grants = new TokenGrantService(
      oauth as unknown as OAuthService,
      audit as unknown as OAuthAuditService,
      metrics,
      dpop,
      deviceFlow,
      oauth as unknown as OAuthTokenIssuerService,
      oauth as unknown as OAuthM2mService,
      mtls,
    );
    // Dispatcher stub delegating to the client-registry mock, mirroring the
    // shared-secret path so the existing audit assertions still hold.
    const clientAuth = {
      authenticate: (input: {
        body: { client_id?: string; client_secret?: string };
      }) =>
        oauth.validateClientWithSecret(input.body.client_id, input.body.client_secret),
      tokenAudiences: () => [],
    };
    controller = new TokenController(
      oauth as unknown as OAuthClientRegistryService,
      audit as unknown as OAuthAuditService,
      metrics,
      grants,
      clientAuth as unknown as ClientAuthService,
    );
  });

  const req = {
    headers: { 'user-agent': 'jest' },
    ip: '10.0.0.1',
  } as unknown as Request;

  it('records token.issued.client_credentials on M2M success', async () => {
    oauth.validateClientWithSecret.mockResolvedValue(m2mClient);
    oauth.issueClientCredentialsToken.mockResolvedValue({
      accessToken: 'jwt',
      expiresIn: 300,
      scope: 'brain:read brain:write brain:admin',
      audience: 'brain',
      tokenType: 'Bearer',
    });

    await controller.token(
      {
        grant_type: 'client_credentials',
        client_id: 'smart-chat-brain',
        client_secret: 'secret',
        scope: 'brain:read brain:write brain:admin',
        audience: 'brain',
      },
      req,
    );

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'token.issued.client_credentials',
        clientId: 'smart-chat-brain',
        sub: 'co_smar_chat',
        scopes: ['brain:read', 'brain:write', 'brain:admin'],
        audience: 'brain',
        success: true,
      }),
    );
  });

  it('records token.failed.invalid_credentials when client unknown', async () => {
    oauth.validateClientWithSecret.mockRejectedValue(
      new UnauthorizedException('Invalid client'),
    );

    await expect(
      controller.token(
        {
          grant_type: 'client_credentials',
          client_id: 'ghost-client',
          client_secret: 'wrong',
          audience: 'brain',
        },
        req,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'token.failed.invalid_credentials',
        clientId: 'ghost-client',
        success: false,
      }),
    );
  });

  it('records token.failed.unsupported_grant when grant not in allowedGrants', async () => {
    oauth.validateClientWithSecret.mockResolvedValue(userClient);
    oauth.validateGrantType.mockImplementation(() => {
      throw new BadRequestException('Grant type "client_credentials" is not allowed for this client');
    });

    await expect(
      controller.token(
        {
          grant_type: 'client_credentials',
          client_id: 'smart-chat',
          client_secret: 'secret',
        },
        req,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'token.failed.unsupported_grant',
        clientId: 'smart-chat',
        success: false,
      }),
    );
  });

  it('records token.failed.audience_violation when audience denied', async () => {
    oauth.validateClientWithSecret.mockResolvedValue(m2mClient);
    oauth.issueClientCredentialsToken.mockRejectedValue(
      new BadRequestException('Audience "admin-panel" is not allowed for this client'),
    );

    await expect(
      controller.token(
        {
          grant_type: 'client_credentials',
          client_id: 'smart-chat-brain',
          client_secret: 'secret',
          audience: 'admin-panel',
        },
        req,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'token.failed.audience_violation',
        clientId: 'smart-chat-brain',
        audience: 'admin-panel',
        success: false,
      }),
    );
  });

  it('records token.failed.scope_violation when scope rejected', async () => {
    oauth.validateClientWithSecret.mockResolvedValue(m2mClient);
    oauth.issueClientCredentialsToken.mockRejectedValue(
      new BadRequestException('Scope(s) not allowed for this client: admin'),
    );

    await expect(
      controller.token(
        {
          grant_type: 'client_credentials',
          client_id: 'smart-chat-brain',
          client_secret: 'secret',
          scope: 'admin',
          audience: 'brain',
        },
        req,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'token.failed.scope_violation',
        clientId: 'smart-chat-brain',
        success: false,
      }),
    );
  });

  it('records token.refreshed on refresh_token grant success', async () => {
    oauth.validateClientWithSecret.mockResolvedValue(userClient);
    oauth.refreshAccessToken.mockResolvedValue({
      accessToken: 'jwt',
      expiresIn: 600,
      refreshToken: 'rt',
      idToken: 'id',
      scope: 'openid profile',
    });

    await controller.token(
      {
        grant_type: 'refresh_token',
        client_id: 'smart-chat',
        client_secret: 'secret',
        refresh_token: 'rt-token',
      },
      req,
    );

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'token.refreshed',
        clientId: 'smart-chat',
        scopes: ['openid', 'profile'],
        success: true,
      }),
    );
  });
});
