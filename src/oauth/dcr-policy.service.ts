import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';
import { SettingsService } from '../common/settings/settings.service';
import { dcrError } from './oauth-errors';

/**
 * What open registration (RFC 7591) is held to. Registration
 * stays open: an MCP client has no other way in. But a stranger's client
 *
 *  - cannot take a name that reads as one of the deployment's own
 *    applications: the consent screen shows the name, and a person reads
 *    "INITE Billing" as INITE's;
 *  - is one of a bounded number per address and per day overall
 *    (DCR_DAILY_CAP_PER_ADDRESS, DCR_DAILY_CAP: runtime settings).
 */
export const DCR_DAILY_CAP_PER_ADDRESS = 'DCR_DAILY_CAP_PER_ADDRESS';
export const DCR_DAILY_CAP = 'DCR_DAILY_CAP';
const DAY_SECONDS = 86400;

/** The family's own names. A registered name may not contain one as a word. */
const RESERVED_WORDS = ['inite', 'atlas', 'brain', 'billing', 'auth', 'evoru', 'break3'];
/** Never part of a stranger's name, even inside a longer word. */
const RESERVED_ANYWHERE = ['inite'];

/** Lower-case letters and digits only, compatibility forms folded (ＩＮＩＴＥ, ⅰ). */
export function nameWords(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Does `name` read as a first-party application? `ownNames` are the names
 * and ids of the deployment's own clients, as the database has them.
 */
export function resemblesFirstParty(name: string, ownNames: readonly string[]): boolean {
  const words = nameWords(name);
  // Any character outside ASCII letters, digits and common punctuation after
  // folding is a look-alike waiting to happen: such a name is refused whole.
   
  if (/[^\x20-\x7e]/.test(name.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''))) return true;
  const joined = words.join('');
  if (RESERVED_ANYWHERE.some((w) => joined.includes(w))) return true;
  if (words.some((w) => RESERVED_WORDS.includes(w))) return true;
  return ownNames.some((own) => {
    const o = nameWords(own).join('');
    return o.length >= 4 && joined.includes(o);
  });
}

function cap(settings: SettingsService, key: string, fallback: number): number {
  const n = Number.parseInt(settings.value(key, ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

@Injectable()
export class DcrPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly settings: SettingsService,
  ) {}

  /** Before a self-registered client is created. Throws RFC 7591 errors or 429. */
  async beforeRegister(input: { name?: string; ip: string }): Promise<void> {
    if (input.name) await this.assertNameAllowed(input.name);
    await this.assertUnderCaps(input.ip);
  }

  private async assertNameAllowed(name: string): Promise<void> {
    const own = await this.prisma.oAuthClient.findMany({
      where: { firstParty: true, NOT: { clientId: { startsWith: 'dcr_' } } },
      select: { clientId: true, name: true },
    });
    const ownNames = own.flatMap((c) => [c.clientId, c.name]);
    if (resemblesFirstParty(name, ownNames)) {
      throw dcrError(
        'invalid_client_metadata',
        'client_name resembles one of this server’s own applications; choose a name of your own (plain ASCII)',
      );
    }
  }

  private async assertUnderCaps(ip: string): Promise<void> {
    const perAddress = cap(this.settings, DCR_DAILY_CAP_PER_ADDRESS, 20);
    const overall = cap(this.settings, DCR_DAILY_CAP, 500);
    const tooMany = () =>
      new HttpException(
        { error: 'too_many_requests', error_description: 'Registration limit reached; try again tomorrow' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    // The overall count is the table itself: it cannot be reset by anyone.
    const today = await this.prisma.oAuthClient.count({
      where: {
        clientId: { startsWith: 'dcr_' },
        createdAt: { gt: new Date(Date.now() - DAY_SECONDS * 1000) },
      },
    });
    if (today >= overall) throw tooMany();
    const mine = await this.redis.incrWithTtl(`dcr:day:${ip}`, DAY_SECONDS);
    if (mine > perAddress) throw tooMany();
  }
}
