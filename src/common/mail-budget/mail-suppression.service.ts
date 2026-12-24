import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { addressHash } from './mail-address';

/** Why an address is on the list. Only `not_me` is written by this service's callers today. */
export type SuppressionReason = 'not_me' | 'bounce' | 'complaint' | 'unsubscribe' | 'operator';
export type SuppressionSource = 'page' | 'provider' | 'operator';

/**
 * Addresses this server does not mail while nobody has proven them.
 *
 * A person who got a mail they did not ask for can say so on a page
 * ("this wasn't me"); from then on no door mails that mailbox. The list is
 * asked by MailBudgetService for every mail to an unproven address, and
 * never for an address a verified account has: a person who has an account
 * here keeps getting its mail, whatever anybody typed elsewhere.
 *
 * Rows are keyed on the hash of the canonical form, so every spelling of a
 * mailbox meets the same row. `expiresAt` lets a row end by itself, which
 * rows written from a mail provider's bounce reports will need.
 */
@Injectable()
export class MailSuppressionService {
  constructor(private readonly prisma: PrismaService) {}

  async isSuppressed(address: string, now: Date = new Date()): Promise<boolean> {
    const row = await this.prisma.mailSuppression.findUnique({
      where: { addressHash: addressHash(address) },
      select: { expiresAt: true },
    });
    return !!row && (row.expiresAt === null || row.expiresAt > now);
  }

  /** Put the mailbox on the list, or renew a row that had ended. `lifts` is kept. */
  async suppress(
    address: string,
    by: { reason: SuppressionReason; source: SuppressionSource; expiresAt?: Date | null },
  ): Promise<void> {
    const hash = addressHash(address);
    const data = { reason: by.reason, source: by.source, expiresAt: by.expiresAt ?? null };
    await this.prisma.mailSuppression.upsert({
      where: { addressHash: hash },
      create: { addressHash: hash, address: address.trim().toLowerCase(), ...data },
      update: data,
    });
  }

  /**
   * The owner lets mail through again from the sign-up page. Once: a row
   * that was lifted and then set again by another "this wasn't me" stays,
   * so nobody can keep undoing a person's answer. Only a `not_me` row is
   * lifted this way; a bounce or a complaint is not the page's to undo.
   */
  async liftFromPage(address: string, now: Date = new Date()): Promise<boolean> {
    const { count } = await this.prisma.mailSuppression.updateMany({
      where: {
        addressHash: addressHash(address),
        reason: 'not_me',
        lifts: 0,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: { expiresAt: now, lifts: { increment: 1 } },
    });
    return count === 1;
  }
}
