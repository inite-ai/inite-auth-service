import type { SecurityEvent, SecurityEventActor } from '../security-events/catalogue';
import type { SecurityEventRecord } from '../security-events/catalogue';
import {
  changeWithSecurityEvents,
  writeSecurityEventIn,
  type ChangeDb,
  type ChangeTx,
} from '../security-events/must-write';

/**
 * The one place the API keys of a person end with the person's place in an
 * organisation.
 *
 * A key issued for a person answers introspection as that person inside the
 * key's organisation (oauth/api-keys.service.ts). The answer is refused at
 * use while the person is not an active member; here the key itself is
 * revoked when the membership ends, so it does not come back when the
 * person does: a member taken back is issued a new key.
 *
 * Every write that can leave a membership other than `active` (a delete, a
 * status that is not the literal `active`) goes through `endMembership` or
 * `revokeMemberKeys`; membership-end-call-sites.spec.ts reads the source
 * and fails for one that does not.
 */
export type MembershipEndCause =
  /** Removed from the organisation, or left it. */
  | 'member_removed'
  /** The membership stays as a row with a status that is not `active`. */
  | 'member_deactivated'
  /** The account itself was disabled: it is a member nowhere while it is. */
  | 'account_disabled';

export interface EndedMembership {
  userId: string;
  /** The organisation left. Absent when the account itself ended: every organisation. */
  organizationId?: string;
  cause: MembershipEndCause;
  /** Who ended it. */
  actor: SecurityEventActor;
}

/**
 * A disabled account, as an ended membership: by the server itself when the
 * disable has a cause of its own, by the operator otherwise.
 */
export const disabledAccount = (
  userId: string,
  by: { actor?: string | null; cause?: string },
): EndedMembership => ({
  userId,
  cause: 'account_disabled',
  actor: by.cause ? { kind: 'system' } : { kind: 'operator', userId: by.actor ?? null },
});

/** The one status a member acts under; what a key's use asks for as well. */
export const isActiveMembership = (status: string | null | undefined): boolean =>
  status === 'active';

/**
 * Revoke, through the transaction that ends the membership, the keys issued
 * for this person in that organisation. Answers the `api_key.revoked` event
 * of each key, for the caller to write in the same transaction: a key is
 * not revoked without its record, and the membership does not end without
 * the revoke. Keys of the organisation itself (no person) are not touched.
 */
export async function revokeMemberKeys(
  tx: ChangeTx,
  ended: EndedMembership,
): Promise<SecurityEvent[]> {
  const keys = await tx.apiKey.findMany({
    where: {
      userId: ended.userId,
      revoked: false,
      ...(ended.organizationId ? { organizationId: ended.organizationId } : {}),
    },
    select: { id: true, organizationId: true },
  });
  if (keys.length === 0) return [];
  await tx.apiKey.updateMany({
    where: { id: { in: keys.map((k) => k.id) }, revoked: false },
    data: { revoked: true, revokedAt: new Date() },
  });
  return keys.map((key) => ({
    event: 'api_key.revoked' as const,
    actor: ended.actor,
    subjectUserId: ended.userId,
    orgId: key.organizationId,
    targetType: 'api_key',
    targetId: key.id,
    details: { cause: ended.cause },
  }));
}

/**
 * `revokeMemberKeys` for a caller that holds its own transaction: the events
 * are stored through it, and answered for the caller to announce once it has
 * committed (`announceSecurityEvents`).
 */
export async function revokeMemberKeysIn(
  tx: ChangeTx,
  ended: EndedMembership,
): Promise<SecurityEventRecord[]> {
  const records: SecurityEventRecord[] = [];
  for (const event of await revokeMemberKeys(tx, ended)) {
    records.push(await writeSecurityEventIn(tx, event));
  }
  return records;
}

/**
 * End a membership: `change` makes the write (the delete, the status), the
 * person's keys in the organisation are revoked, and the events of both are
 * stored, in one transaction. `change` writes through `tx` only.
 */
export async function endMembership<T>(
  db: ChangeDb,
  ended: EndedMembership,
  change: (tx: ChangeTx) => Promise<T>,
): Promise<T> {
  const made = await changeWithSecurityEvents(
    db,
    async (tx) => {
      const result = await change(tx);
      return { result, events: await revokeMemberKeys(tx, ended) };
    },
    (done) => done.events,
  );
  return made.result;
}
