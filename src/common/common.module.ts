import { Module, Global } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerService } from './logger.service';
import { JwksService } from './jwks.service';
import { RedisService } from './redis.service';
import { MetricsService } from './metrics.service';
import { DbHealthService } from './db-health.service';
import { FieldCrypto } from './field-crypto';
import { AppSettingsStore } from './settings/app-settings.store';
import { SettingsService } from './settings/settings.service';

const fieldCryptoProvider = {
  provide: FieldCrypto,
  useFactory: (config: ConfigService): FieldCrypto =>
    FieldCrypto.fromEnv(config.get<string>('FIELD_ENCRYPTION_KEY')),
  inject: [ConfigService],
};
import { EvmSignatureService } from './evm-signature.service';
import { SignupPolicyService } from './signup/signup-policy.service';
import { DisposableListService } from './signup/disposable-list.service';
import { SignupQuotaService } from './signup/signup-quota.service';
import { MailDomainResolver } from './signup/mail-domain-resolver.service';
import { SubnetRateLimiter } from './signup/subnet-rate-limiter.service';
import { RedisThrottlerStorage } from './throttle/redis-throttler.storage';
import { SignInPressureService } from './throttle/sign-in-pressure.service';

@Global()
@Module({
  providers: [
    LoggerService,
    JwksService,
    RedisService,
    MetricsService,
    DbHealthService,
    fieldCryptoProvider,
    AppSettingsStore,
    SettingsService,
    EvmSignatureService,
    SignupPolicyService,
    SignupQuotaService,
    MailDomainResolver,
    DisposableListService,
    SubnetRateLimiter,
    RedisThrottlerStorage,
    SignInPressureService,
  ],
  exports: [
    LoggerService,
    JwksService,
    RedisService,
    MetricsService,
    DbHealthService,
    FieldCrypto,
    AppSettingsStore,
    SettingsService,
    EvmSignatureService,
    SignupPolicyService,
    SignupQuotaService,
    DisposableListService,
    SubnetRateLimiter,
    RedisThrottlerStorage,
    SignInPressureService,
  ],
})
export class CommonModule {}



