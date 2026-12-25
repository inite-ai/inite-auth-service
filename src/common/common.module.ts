import { bindDeploymentConfig } from './deployment-config';
import { Module, Global } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerService } from './logger.service';
import { JwksService } from './jwks.service';
import { RedisService } from './redis.service';
import { MetricsService } from './metrics.service';
import { DbHealthService } from './db-health.service';
import { ReadinessService } from './readiness.service';
import { ReadinessController } from './readiness.controller';
import { FieldCrypto } from './field-crypto';
import { AppSettingsStore } from './settings/app-settings.store';
import { SettingsService } from './settings/settings.service';

const fieldCryptoProvider = {
  provide: FieldCrypto,
  useFactory: (config: ConfigService): FieldCrypto =>
    FieldCrypto.fromEnv(config.get<string>('FIELD_ENCRYPTION_KEY')),
  inject: [ConfigService],
};

// Helpers outside the injector read the same configuration (deployment-config.ts).
const deploymentConfigBinding = {
  provide: 'DEPLOYMENT_CONFIG_BINDING',
  useFactory: (config: ConfigService): true => {
    bindDeploymentConfig(config);
    return true;
  },
  inject: [ConfigService],
};
import { EvmSignatureService } from './evm-signature.service';
import { SignupPolicyService } from './signup/signup-policy.service';
import { DisposableListService } from './signup/disposable-list.service';
import { ChallengeService } from './challenge/challenge.service';
import { ChallengeGuard } from './challenge/challenge.guard';
import { SignupQuotaService } from './signup/signup-quota.service';
import { MailDomainResolver } from './signup/mail-domain-resolver.service';
import { SubnetRateLimiter } from './signup/subnet-rate-limiter.service';
import { RedisThrottlerStorage } from './throttle/redis-throttler.storage';
import { SignInPressureService } from './throttle/sign-in-pressure.service';

@Global()
@Module({
  controllers: [ReadinessController],
  providers: [
    LoggerService,
    JwksService,
    RedisService,
    MetricsService,
    DbHealthService,
    ReadinessService,
    fieldCryptoProvider,
    deploymentConfigBinding,
    AppSettingsStore,
    SettingsService,
    EvmSignatureService,
    SignupPolicyService,
    SignupQuotaService,
    MailDomainResolver,
    DisposableListService,
    ChallengeService,
    ChallengeGuard,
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
    ChallengeService,
    ChallengeGuard,
    SubnetRateLimiter,
    RedisThrottlerStorage,
    SignInPressureService,
  ],
})
export class CommonModule {}



