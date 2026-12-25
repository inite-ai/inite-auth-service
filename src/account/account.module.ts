import { Global, Module } from '@nestjs/common';
import { AccountStateService } from './account-state.service';
import { UnverifiedAccountsService } from './unverified-accounts.service';
import { EmailRequirementService } from './email-requirement.service';

/**
 * Global so the sign-in, identity and admin modules end an account's access
 * through the same service without importing each other.
 */
@Global()
@Module({
  providers: [AccountStateService, UnverifiedAccountsService, EmailRequirementService],
  exports: [AccountStateService, UnverifiedAccountsService],
})
export class AccountModule {}
