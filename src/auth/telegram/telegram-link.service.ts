import { ConflictException, Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis.service';
import { LoggerService } from '../../common/logger.service';
import { TelegramAuthError } from './contracts/telegram-auth.error';
import { TelegramUser } from './contracts/telegram-user';
import { TelegramBot } from './contracts/telegram-bot';
import { TELEGRAM_PROVIDER, toProfile } from './telegram-auth.service';
import { hasWayInWithout, lastWayIn } from '../../account/ways-in';
import { refusal } from '../../common/problem/refusal';

const telegramLinkedMeanwhile = (): ConflictException =>
  refusal(new ConflictException('This Telegram account was linked a moment ago. Try again.'), 'conflict');

/** A link ticket lives as long as a person needs to sign in on the web and confirm. */
export const LINK_TICKET_TTL_SECONDS = 15 * 60;
const TICKET_KEY = (ticket: string) => `telegram:link:${ticket}`;

/** What a ticket holds: the verified Telegram user and the bot that vouched for them. */
interface LinkTicket {
  user: TelegramUser;
  bot: { name: string; username: string };
  clientId: string;
}

export type LinkOutcome = 'created' | 'unchanged' | 'moved';

/** Who a ticket names, for the confirming page: the numeric id and the @username, never only the name its owner typed. */
export interface TicketHolder {
  id: string;
  username: string | null;
  firstName: string | null;
}

/**
 * Attaching a Telegram user to an INITE account that already exists.
 *
 * Signing in through a Mini App opens an account for a Telegram user nobody
 * linked yet. A product whose Mini App serves only people who already have an
 * account (inite.ai's cabinet, inite.digital's operator app) asks instead for
 * a link ticket: auth verified the initData, so the ticket proves the
 * Telegram side; the person then signs in to INITE on the web and confirms
 * there, and `redeem` runs with this server's own token of that sign-in,
 * which proves the INITE side (telegram-link.controller.ts). Neither proof
 * is the product's own: no product checks a Telegram signature.
 */
@Injectable()
export class TelegramLinkService {
  private readonly logger = new LoggerService();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {
    this.logger.setContext('TelegramLinkService');
  }

  /** A one-use ticket naming a verified Telegram user, for `redeem`. */
  async issueTicket(user: TelegramUser, bot: TelegramBot, clientId: string): Promise<string> {
    const ticket = crypto.randomBytes(32).toString('base64url');
    const data: LinkTicket = {
      user,
      bot: { name: bot.name, username: bot.username },
      clientId,
    };
    await this.redis.set(TICKET_KEY(ticket), JSON.stringify(data), LINK_TICKET_TTL_SECONDS);
    return ticket;
  }

  /**
   * Link the ticket's Telegram user to this INITE user. A Telegram user
   * linked to another account moves here: both sides are proven at this
   * moment, and the newest confirmation is the one the person meant.
   */
  async redeem(
    ticket: string,
    userId: string,
  ): Promise<{ telegram: TicketHolder; outcome: LinkOutcome }> {
    const raw = ticket ? await this.redis.getDel(TICKET_KEY(ticket)) : null;
    if (!raw) throw new TelegramAuthError('ticket_invalid');
    const saved = JSON.parse(raw) as LinkTicket;
    const profile = toProfile(saved.user, {
      name: saved.bot.name,
      username: saved.bot.username,
      botId: '',
      token: '',
      clients: [saved.clientId],
    });
    const snapshot = {
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      profile: profile.raw as object,
    };

    const existing = await this.prisma.oAuthIdentity.findUnique({
      where: {
        provider_providerSubject: { provider: TELEGRAM_PROVIDER, providerSubject: saved.user.id },
      },
    });
    let outcome: LinkOutcome;
    if (!existing) {
      await this.prisma.oAuthIdentity
        .create({
          data: {
            userId,
            provider: TELEGRAM_PROVIDER,
            providerSubject: saved.user.id,
            email: null,
            emailVerified: false,
            ...snapshot,
          },
        })
        .catch((error: unknown) => {
          // The identity is unique: another request linked this Telegram user a moment ago.
          if ((error as { code?: unknown })?.code === 'P2002') throw telegramLinkedMeanwhile();
          throw error;
        });
      outcome = 'created';
    } else if (existing.userId === userId) {
      await this.prisma.oAuthIdentity.update({ where: { id: existing.id }, data: snapshot });
      outcome = 'unchanged';
    } else {
      // The account it leaves keeps a way in, or the move is refused: a
      // Telegram-only account would otherwise be left with none (account/ways-in.ts).
      if (!(await hasWayInWithout(this.prisma, existing.userId, { identities: 1 }))) {
        throw lastWayIn('For the account it is linked to now, this Telegram account');
      }
      await this.prisma.oAuthIdentity.update({
        where: { id: existing.id },
        data: { userId, ...snapshot },
      });
      outcome = 'moved';
    }
    this.logger.auth('Telegram linked by ticket', {
      bot: saved.bot.name,
      clientId: saved.clientId,
      userId,
      outcome,
      ...(outcome === 'moved' ? { fromUserId: existing!.userId } : {}),
    });
    return {
      telegram: {
        id: saved.user.id,
        username: saved.user.username,
        firstName: saved.user.firstName,
      },
      outcome,
    };
  }

  /**
   * Take Telegram off this person's account: the identity goes, so a Mini
   * App open no longer finds them. With `telegramId`, only that one.
   */
  async unlink(userId: string, telegramId?: string): Promise<{ removed: number }> {
    const where = {
      userId,
      provider: TELEGRAM_PROVIDER,
      ...(telegramId ? { providerSubject: telegramId } : {}),
    };
    // Refused when nothing else would let the account in afterwards (account/ways-in.ts).
    const going = await this.prisma.oAuthIdentity.count({ where });
    if (going > 0 && !(await hasWayInWithout(this.prisma, userId, { identities: going }))) {
      throw lastWayIn('Telegram');
    }
    const { count } = await this.prisma.oAuthIdentity.deleteMany({ where });
    this.logger.auth('Telegram unlinked', { userId, removed: count });
    return { removed: count };
  }
}
