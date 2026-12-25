import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { SettingsService } from '../../common/settings/settings.service';
import { fakeSettings } from '../../common/settings/settings.test-fixture';
import { PrismaService } from '../../prisma/prisma.service';
import { BackchannelLogoutService } from '../../oauth/backchannel-logout.service';
import { SetBuilderService } from '../../ssf/set-builder.service';
import { TokenMintService } from '../token-mint.service';
import { TokensModule } from '../tokens.module';

/**
 * Inside Nest every issuing service gets the one TokenMintService of
 * TokensModule; built by constructor (the unit suite), it mints over what it
 * was given. Either way the same class builds and signs.
 */
describe('TokenMintService wiring', () => {
  const config = { get: (_k: string, d?: string) => d } as unknown as ConfigService;

  it('is the one instance the issuing services are given', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ global: true, secret: 'wiring-spec-dummy-secret' }), TokensModule],
      providers: [
        BackchannelLogoutService,
        SetBuilderService,
        { provide: PrismaService, useValue: {} },
      ],
    })
      .useMocker((token) => {
        if (token === ConfigService) return config;
        if (token === SettingsService) return fakeSettings({});
        return undefined;
      })
      .compile();

    const mint = moduleRef.get(TokenMintService);
    expect(mint).toBeInstanceOf(TokenMintService);
    expect((moduleRef.get(BackchannelLogoutService) as unknown as { tokenMint: unknown }).tokenMint).toBe(mint);
    expect((moduleRef.get(SetBuilderService) as unknown as { tokenMint: unknown }).tokenMint).toBe(mint);
    expect(mint.issuer()).toBe('http://localhost:3002');
  });

  it('built without a JwtService it signs no JWT, and says so', () => {
    const mint = TokenMintService.over({ config });
    expect(() => mint.logout({ audience: 'rp', sub: 'did:key:z6Mk-person' })).toThrow(
      'TokenMintService was built without a JwtService',
    );
  });

  it('built without a private key it signs no security event token', async () => {
    const mint = TokenMintService.over({ config });
    await expect(mint.event({ eventType: 'e', subject: 's', audience: [] })).resolves.toBeNull();
  });
});
