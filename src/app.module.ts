import { tokenIssuer } from './tokens/issuer';
import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { validateEnv } from './common/env.validation';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { NetworkThrottlerGuard } from './common/network-throttler.guard';
import { THROTTLER_OPTIONS } from './common/throttle/throttler-options';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { FederationModule } from './auth/federation/federation.module';
import { TelegramModule } from './auth/telegram/telegram.module';
import { OtpModule } from './auth/otp/otp.module';
import { WalletModule } from './auth/wallet/wallet.module';
import { IdentityModule } from './identity/identity.module';
import { OAuthModule } from './oauth/oauth.module';
import { SessionModule } from './session/session.module';
import { EmailModule } from './email/email.module';
import { AdminModule } from './admin/admin.module';
import { RbacModule } from './rbac/rbac.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { SsfModule } from './ssf/ssf.module';
import { ScimModule } from './scim/scim.module';
import { StorefrontOrgsModule } from './customer-lane/storefront-orgs.module';
import { AppOrgsModule } from './app-orgs/app-orgs.module';
import { PartnerRoleModule } from './service-roles/partner-role.module';
import { SamlModule } from './auth/saml/saml.module';
import { AuditModule } from './audit/audit.module';
import { AccessModule } from './access/access.module';
import { SecurityEventsModule } from './security-events/security-events.module';
import { AccountModule } from './account/account.module';
import { RevocationModule } from './revocation/revocation.module';
import { CommonModule } from './common/common.module';
import { MailBudgetModule } from './common/mail-budget/mail-budget.module';
import { DpopModule } from './oauth/dpop.module';
import { TokensModule } from './tokens/tokens.module';
import { HealthController } from './common/health.controller';
import { RequestContextMiddleware } from './common/request-context.middleware';

@Module({
  imports: [
    // Configuration
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      // Fail fast at boot on missing/malformed critical config instead of at
      // the first token mint / DB query / crypto op. See env.validation.ts.
      validate: validateEnv,
    }),

    // Rate limiting (global default: 60 req/min). Counters live in Redis so a
    // limit survives a restart and holds across instances
    // (common/throttle/throttler-options.ts).
    ThrottlerModule.forRootAsync(THROTTLER_OPTIONS),

    // Scheduled tasks
    ScheduleModule.forRoot(),

    // Database (Prisma - global module)
    PrismaModule,

    // JWT: RS256 (JWKS) when JWT_PRIVATE_KEY set, else HS256 (JWT_SECRET).
    //
    // HS256 is dev-only. In production we hard-fail at boot if a private
    // key is missing — letting it silently fall through to HS256 means
    // anyone with the symmetric secret can mint tokens, and that secret
    // ends up in env-files and CI logs.
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const privateKey = configService.get<string>('JWT_PRIVATE_KEY');
        const issuer = tokenIssuer(configService);
        const nodeEnv = configService.get<string>('NODE_ENV', 'development');

        if (nodeEnv === 'production' && !privateKey) {
          throw new Error(
            'JWT_PRIVATE_KEY must be set in production. HS256 fallback is dev-only.',
          );
        }

        if (privateKey) {
          return {
            secretOrPrivateKey: privateKey,
            signOptions: {
              algorithm: 'RS256',
              issuer,
              // The kid stamped on issued tokens. Defaults to the historical
              // auth-rs256-key-1; set JWT_ACTIVE_KID when rotating so the
              // header matches the newly-active JWKS entry (see JwksService).
              keyid: configService.get<string>('JWT_ACTIVE_KID', 'auth-rs256-key-1'),
            },
            verifyOptions: {
              algorithms: ['RS256'],
              issuer,
            },
          };
        }
        return {
          secret: configService.get<string>('JWT_SECRET'),
          signOptions: { algorithm: 'HS256', issuer },
          verifyOptions: { algorithms: ['HS256'], issuer },
        };
      },
    }),

    // Token minting (global): TokenMintService, over the JwtService above
    TokensModule,

    // Common Module (global)
    CommonModule,
    MailBudgetModule,

    // Audit (global) — durable OAuth + client lifecycle audit trail
    AuditModule,
    SecurityEventsModule,
    AccessModule,
    DpopModule,
    RevocationModule,
    AccountModule,

    // Feature Modules
    AuthModule,
    FederationModule,
    TelegramModule,
    OtpModule,
    WalletModule,
    IdentityModule,
    OAuthModule,
    SessionModule,
    EmailModule,
    AdminModule,
    RbacModule,
    OrganizationsModule,
    SsfModule,
    ScimModule,
    StorefrontOrgsModule,
    AppOrgsModule,
    PartnerRoleModule,
    SamlModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      // Per client address, IPv6 per /64 (network-throttler.guard.ts).
      useClass: NetworkThrottlerGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Correlation ID + AsyncLocalStorage context must wrap ALL
    // requests so every log line and audit row picks up the
    // current request's ID.
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
