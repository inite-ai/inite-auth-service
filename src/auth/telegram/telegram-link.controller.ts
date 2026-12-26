import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RecentAuthGuard } from '../recent-auth.guard';
import { CurrentUser } from '../decorators/current-user.decorator';
import { AuthenticatedUser } from '../authenticated-user';
import { TelegramAuthService } from './telegram-auth.service';
import { TelegramLinkService } from './telegram-link.service';
import { TelegramAuthError } from './contracts/telegram-auth.error';
import { TelegramLinkDto } from './dto/telegram-link.dto';
import { TelegramUnlinkDto } from './dto/telegram-unlink.dto';
import { Access } from '../../access/access.decorator';

/**
 * Attaching Telegram to an INITE account that already exists (TelegramLinkService).
 * Off with the rest of the provider (404).
 *
 *   POST /v1/auth/telegram/link { ticket }
 *        → links the ticket's Telegram user (from a Mini App sign-in with
 *          create_user: false) to the signed-in person's account.
 *   POST /v1/auth/telegram/unlink { telegram_id? }
 *        → takes Telegram (that id, or every one) off that person's account.
 *
 * Who can call them: the person, with the first-party token this server's
 * own sign-in hands its account pages (`token_use: "session"`, token-use.ts).
 * A product's access token is not admitted, whatever its audience: neither
 * route is marked AcceptsAuthResourceToken, so a product sends the person to
 * the account pages here to confirm. A machine token is refused by the guard.
 *
 * Both change what signs the account in, so both ask for a recent sign-in
 * (RecentAuthGuard), as linking a wallet and adding a passkey do: a session
 * or token left open is not enough to attach somebody's Telegram to the
 * account, or to take the owner's off.
 */
@ApiTags('auth')
@Access.person()
@Controller({ path: 'auth/telegram', version: '1' })
export class TelegramLinkController {
  constructor(
    private readonly telegram: TelegramAuthService,
    private readonly links: TelegramLinkService,
  ) {}

  @Post('link')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RecentAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Link a Mini App sign-in ticket to the signed-in person' })
  async link(@CurrentUser() principal: AuthenticatedUser, @Body() body: TelegramLinkDto) {
    this.telegram.assertEnabled();
    if (principal.kind !== 'user') {
      throw new ForbiddenException({
        error: 'access_denied',
        error_description: 'user_token_required',
      });
    }
    try {
      const { telegram, outcome } = await this.links.redeem(body.ticket, principal.userId);
      return {
        telegram: { id: telegram.id, username: telegram.username, first_name: telegram.firstName },
        outcome,
      };
    } catch (err) {
      if (err instanceof TelegramAuthError) {
        throw new BadRequestException({ error: 'invalid_grant', error_description: err.reason });
      }
      throw err;
    }
  }

  @Post('unlink')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RecentAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: "Take Telegram off the signed-in person's account" })
  async unlink(@CurrentUser() principal: AuthenticatedUser, @Body() body: TelegramUnlinkDto) {
    this.telegram.assertEnabled();
    if (principal.kind !== 'user') {
      throw new ForbiddenException({
        error: 'access_denied',
        error_description: 'user_token_required',
      });
    }
    return this.links.unlink(principal.userId, body.telegram_id);
  }
}
