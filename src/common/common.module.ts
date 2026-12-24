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
  ],
})
export class CommonModule {}



