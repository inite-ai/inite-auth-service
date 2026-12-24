import { Global, Module } from '@nestjs/common';
import { MailBudgetService } from './mail-budget.service';

/** Global, like the sign-up policy: every module that sends mail asks the same budget. */
@Global()
@Module({
  providers: [MailBudgetService],
  exports: [MailBudgetService],
})
export class MailBudgetModule {}
