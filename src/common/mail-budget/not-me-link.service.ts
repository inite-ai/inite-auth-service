import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { RedisService } from '../redis.service';

/** As long as an unverified account may sit before it is removed, and a little more. */
const LINK_TTL_SECONDS = 7 * 24 * 60 * 60;
const key = (token: string): string =>
  `mail:notme:${crypto.createHash('sha256').update(token).digest('hex')}`;

/**
 * The token behind the "this wasn't me" link of a mail to an unproven
 * address. Only its hash is stored, next to the address the mail went to;
 * the token is in that mail and nowhere else, so following the link shows
 * the mailbox was read. Used once.
 */
@Injectable()
export class NotMeLinkService {
  constructor(private readonly redis: RedisService) {}

  async issue(address: string): Promise<string> {
    const token = crypto.randomBytes(32).toString('base64url');
    await this.redis.set(key(token), address, LINK_TTL_SECONDS);
    return token;
  }

  /** The address the token was mailed to, or null. The token is spent either way. */
  redeem(token: string): Promise<string | null> {
    return this.redis.getDel(key(token));
  }
}
