import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { RedisService } from '../common/redis.service';
import type { SessionHolder } from './browser-session-holder';

interface StoredTicket extends SessionHolder {
  userCode: string;
}

/** Long enough to compare the code with the device; short enough to go stale. */
export const DEVICE_TICKET_TTL_SECONDS = 600;

/**
 * The device approval ticket (RFC 8628 §3.3, §5.4): proof that this server
 * showed this browser session the application, the scopes and the user code
 * of one device request, required back with the person's answer.
 *
 * The same construction as the consent ticket (consent-ticket.service.ts):
 * issued to one session and account, spent by the first answer (atomic
 * GETDEL), stored under its hash, and the device request that is approved is
 * the one stored with it, never one named with the decision.
 */
@Injectable()
export class DeviceApprovalTicketService {
  constructor(private readonly redis: RedisService) {}

  async issue(holder: SessionHolder, userCode: string): Promise<string> {
    const ticket = randomBytes(32).toString('base64url');
    const stored: StoredTicket = { ...holder, userCode };
    await this.redis.set(this.key(ticket), JSON.stringify(stored), DEVICE_TICKET_TTL_SECONDS);
    return ticket;
  }

  /** Spend a ticket. The same 400 for unknown, expired, spent and someone else's. */
  async consume(ticket: unknown, holder: SessionHolder): Promise<string> {
    const refused = new BadRequestException({
      error: 'invalid_request',
      error_description: 'The device request has expired or was already answered',
    });
    if (typeof ticket !== 'string' || ticket.length < 20 || ticket.length > 128) throw refused;
    const raw = await this.redis.getDel(this.key(ticket));
    if (!raw) throw refused;
    let stored: StoredTicket;
    try {
      stored = JSON.parse(raw) as StoredTicket;
    } catch {
      throw refused;
    }
    // Spent either way: a ticket presented by another session is not left usable.
    if (stored.sessionId !== holder.sessionId || stored.userId !== holder.userId) throw refused;
    return stored.userCode;
  }

  private key(ticket: string): string {
    return `oauth:device-ticket:${createHash('sha256').update(ticket).digest('hex')}`;
  }
}
