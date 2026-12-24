import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from '../prisma/prisma.module';
import { SecurityEventsRetention } from './security-events.retention';
import { SecurityEventsService } from './security-events.service';
import { SecurityEventsStore } from './security-events.store';
import { SignInEventsInterceptor } from './sign-in-events.interceptor';

/**
 * Security events: the catalogue, the one emitter, the table and its
 * retention. Global, so any module can inject the emitter or the store.
 */
@Global()
@Module({
  imports: [PrismaModule],
  providers: [
    SecurityEventsStore,
    SecurityEventsService,
    SecurityEventsRetention,
    { provide: APP_INTERCEPTOR, useClass: SignInEventsInterceptor },
  ],
  exports: [SecurityEventsService, SecurityEventsStore],
})
export class SecurityEventsModule {}
