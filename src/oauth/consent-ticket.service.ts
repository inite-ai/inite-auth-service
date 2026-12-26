import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { RedisService } from '../common/redis.service';

/** What the person was shown, and so what an approval may turn into a code. */
export interface ConsentTicketRequest {
  clientId: string;
  redirectUri: string;
  /** The normalised scope the server would grant, not the one the page sent. */
  scope: string;
  state?: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  nonce?: string;
  acrValues?: string;
  resource?: string;
  /** Raw RFC 9396 JSON, with the wallet default already added. */
  authorizationDetails?: string;
  organization?: string;
  customer?: string;
  /** OIDC max_age in seconds, when the request carried one. */
  maxAge?: number;
}

interface StoredTicket {
  sessionId: string;
  userId: string;
  request: ConsentTicketRequest;
}

export interface TicketHolder {
  sessionId: string;
  userId: string;
}

/** Long enough to read the screen and find a passkey; short enough to go stale. */
export const CONSENT_TICKET_TTL_SECONDS = 600;

/**
 * The consent ticket: proof that the server put this exact question (client,
 * redirect URI, scope, grants) to this session, handed to the consent screen
 * and required back with the person's answer.
 *
 * It is what makes "the person pressed Allow" different from "something
 * with the session called the endpoint": a decision without a ticket this
 * server issued to the same session and account is refused, the ticket is
 * spent by the first answer (atomic GETDEL), and the code is built from the
 * stored request, never from what the page sends with the decision. Stored
 * under its hash, so a dump of the store holds no usable ticket.
 */
@Injectable()
export class ConsentTicketService {
  constructor(private readonly redis: RedisService) {}

  async issue(holder: TicketHolder, request: ConsentTicketRequest): Promise<string> {
    const ticket = randomBytes(32).toString('base64url');
    const stored: StoredTicket = { ...holder, request };
    await this.redis.set(this.key(ticket), JSON.stringify(stored), CONSENT_TICKET_TTL_SECONDS);
    return ticket;
  }

  /** Spend a ticket. Throws the same 400 for unknown, expired, spent and someone else's. */
  async consume(ticket: string, holder: TicketHolder): Promise<ConsentTicketRequest> {
    const refused = new BadRequestException({
      error: 'invalid_request',
      error_description: 'The consent request has expired or was already answered',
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
    return stored.request;
  }

  private key(ticket: string): string {
    return `oauth:consent-ticket:${createHash('sha256').update(ticket).digest('hex')}`;
  }
}
