import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AccessObservationsService } from './access-observations.service';
import { AccessPolicyInterceptor } from './access-policy.interceptor';

/**
 * The caller as one typed value (principal.ts) and the comparison of every
 * admitted request with its route's `@Access` declaration (observe by default).
 */
@Global()
@Module({
  providers: [
    AccessObservationsService,
    { provide: APP_INTERCEPTOR, useClass: AccessPolicyInterceptor },
  ],
  exports: [AccessObservationsService],
})
export class AccessModule {}
