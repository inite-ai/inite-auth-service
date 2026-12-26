import { Module } from '@nestjs/common';
import { EmailService } from './email.service';
import { EmailTransport } from './email-transport.service';
import { MailLanguageService } from './mail-language.service';

@Module({
  providers: [EmailService, EmailTransport, MailLanguageService],
  exports: [EmailService],
})
export class EmailModule {}





