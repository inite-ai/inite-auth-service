import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Access } from '../access/access.decorator';
import { VerifyMagicLinkDto } from './dto/verify-magic-link.dto';
import { MailPreferenceService } from './mail-preference.service';

/**
 *   POST /v1/auth/mail/not-me  → "this wasn't me", from the link of a mail
 *   POST /v1/auth/mail/allow   → "write to me again", from the sign-up page
 *
 * Both are POSTs a page sends when its button is pressed. The mailed link
 * itself is a GET to that page and changes nothing: mail scanners follow
 * links, and a scanner must not be able to answer for the person.
 */
@ApiTags('auth')
@Controller({ path: 'auth/mail', version: '1' })
export class MailPreferenceController {
  constructor(private readonly preferences: MailPreferenceService) {}

  @Access.public('the mailed token is the proof')
  @Post('not-me')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async notMe(@Body() body: VerifyMagicLinkDto) {
    await this.preferences.notMe(body.token);
    return { success: true };
  }

  @Access.public('acts only on the sign-up this browser session started')
  @Post('allow')
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async allow(@Req() req: Request) {
    await this.preferences.allowAgain(req.session?.signup);
    return { success: true };
  }
}
