import { Global, Module } from '@nestjs/common';
import { AccountStateService } from './account-state.service';
import { UnverifiedAccountsService } from './unverified-accounts.service';
import { EmailRequirementService } from './email-requirement.service';
import { TwoFactorResetService } from './two-factor-reset.service';

/**
 * Global so the sign-in, identity and admin modules end an account's access
 * through the same service without importing each other.
 */
@Global()
@Module({
  providers: [
    AccountStateService,
    UnverifiedAccountsService,
    EmailRequirementService,
    TwoFactorResetService,
  ],
  exports: [AccountStateService, UnverifiedAccountsService, TwoFactorResetService],
})
export class AccountModule {}
