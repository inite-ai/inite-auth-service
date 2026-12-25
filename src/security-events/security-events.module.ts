import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from '../prisma/prisma.module';
import { AccountAutoSuspension } from './account-auto-suspension';
import { SecurityAlertsEvaluator } from './security-alerts.evaluator';
import { SecurityBurstsStore } from './security-bursts.store';
import { SecurityEventsRetention } from './security-events.retention';
import { SecurityEventsService } from './security-events.service';
import { SecurityEventsStore } from './security-events.store';
import { SignInEventsInterceptor } from './sign-in-events.interceptor';

/**
 * Security events: the catalogue, the one emitter, the table, its
 * retention, the burst questions and the alerts raised from them. Global,
 * so any module can inject the emitter or a store.
 */
@Global()
@Module({
  imports: [PrismaModule],
  providers: [
    SecurityEventsStore,
    SecurityEventsService,
    SecurityEventsRetention,
    SecurityBurstsStore,
    AccountAutoSuspension,
    SecurityAlertsEvaluator,
    { provide: APP_INTERCEPTOR, useClass: SignInEventsInterceptor },
  ],
  exports: [SecurityEventsService, SecurityEventsStore, SecurityBurstsStore],
})
export class SecurityEventsModule {}
