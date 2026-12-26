import { Module } from '@nestjs/common';
import { IdentityService } from './identity.service';
import { IdentityMfaService } from './identity-mfa.service';
import { IdentityAccountService } from './identity-account.service';
import { IdentityEmailService } from './identity-email.service';
import { TonWalletService } from './ton-wallet.service';
import { EvmWalletLinkService } from './evm-wallet-link.service';
import { DidService } from './did.service';
import { IdentityController } from './identity.controller';
import { EmailModule } from '../email/email.module';
import { EmailCodeLimitsService } from './email-code-limits.service';
import { EmailAttachService } from './email-attach.service';
import { EmailAttachController } from './email-attach.controller';
import { SecondFactorService } from './second-factor.service';
import { TwoFactorStepUpController } from './two-factor-step-up.controller';

@Module({
  imports: [EmailModule],
  providers: [
    IdentityService,
    IdentityMfaService,
    SecondFactorService,
    IdentityAccountService,
    IdentityEmailService,
    EmailCodeLimitsService,
    EmailAttachService,
    TonWalletService,
    EvmWalletLinkService,
    DidService,
  ],
  controllers: [IdentityController, EmailAttachController, TwoFactorStepUpController],
  exports: [IdentityService, DidService, IdentityEmailService, SecondFactorService],
})
export class IdentityModule {}
