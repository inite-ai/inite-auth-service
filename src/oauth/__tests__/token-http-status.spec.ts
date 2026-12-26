import { BadRequestException, INestApplication, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { OAuthAuditService } from '../../audit/oauth-audit.service';
import { MetricsService } from '../../common/metrics.service';
import { ClientAuthService } from '../client-auth.service';
import { DemoGrantThrottlerGuard } from '../demo-grant-throttler.guard';
import { OAuthClientRegistryService } from '../oauth-client-registry.service';
import { TokenGrantService } from '../token-grant.service';
import { TokenEndpointThrottlerGuard } from '../token-throttler.guard';
import { TokenController } from '../token.controller';
import { captureSecurityEvents } from '../../security-events/security-events.test-fixture';

describe('OAuth token HTTP response (RFC 6749 section 5)', () => {
  let app: INestApplication;
  const refresh = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TokenController],
      providers: [
        {
          provide: ClientAuthService,
          useValue: { authenticate: () => ({ clientId: 'test' }), tokenAudiences: () => [] },
        },
        { provide: OAuthClientRegistryService, useValue: { validateGrantType: jest.fn() } },
        { provide: OAuthAuditService, useValue: { record: jest.fn() } },
        {
          provide: MetricsService,
          useValue: { tokenLatency: { startTimer: () => jest.fn() }, tokenFailures: { inc: jest.fn() } },
        },
        { provide: TokenGrantService, useValue: { grantRefreshToken: refresh } },
      ],
    })
      .overrideGuard(TokenEndpointThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(DemoGrantThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  const post = () =>
    request(app.getHttpServer())
      .post('/v1/oauth/token')
      .type('form')
      .send({ grant_type: 'refresh_token', client_id: 'test', refresh_token: 'dummy' });

  it('returns 200 even on POST so strict clients accept the rotated pair', async () => {
    const pair = {
      access_token: 'dummy-access',
      refresh_token: 'dummy-next',
      token_type: 'Bearer',
    };
    refresh.mockResolvedValueOnce(pair);
    await post().expect(200, pair);
  });

  it('preserves invalid_grant without returning a token on denied refresh', async () => {
    const denial = { error: 'invalid_grant', error_description: 'Expired' };
    refresh.mockRejectedValueOnce(new BadRequestException(denial));
    const events = captureSecurityEvents();
    try {
      await post().expect(400, denial);
      // The refusal is recorded beside the answer, not in it.
      expect(events.records).toEqual([
        expect.objectContaining({ event: 'token.refused', reason: 'invalid_grant', clientId: 'test' }),
      ]);
    } finally {
      events.restore();
    }
  });
});
