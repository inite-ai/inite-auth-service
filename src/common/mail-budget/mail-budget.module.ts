import { Global, Module } from '@nestjs/common';
import { MailBudgetService } from './mail-budget.service';
import { MailSuppressionService } from './mail-suppression.service';
import { NotMeLinkService } from './not-me-link.service';

/** Global, like the sign-up policy: every module that sends mail asks the same budget. */
@Global()
@Module({
  providers: [MailBudgetService, MailSuppressionService, NotMeLinkService],
  exports: [MailBudgetService, MailSuppressionService, NotMeLinkService],
})
export class MailBudgetModule {}
