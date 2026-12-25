import { emitSecurityEvent } from '../../security-events/emit';
import type { SignupDoor } from '../../security-events/catalogue';

export type { SignupDoor };

export interface AccountCreated {
  door: SignupDoor;
  userId: string;
  /** The OAuth client the sign-in was for, when the door knows it. */
  clientId?: string | null;
  /** Whether the account starts with a contact somebody proved or vouched for: an address, or a Telegram account. */
  contactProven: boolean;
}

/** The catalogue name every account creation is recorded under. */
export const ACCOUNT_CREATED_EVENT = 'account.created';

/**
 * One security event per account created, the same shape from every door:
 * which door, for which client if known, and whether a contact was proven.
 * No e-mail or wallet address is in it: the user id is the only reference.
 */
export function logAccountCreated(created: AccountCreated): void {
  emitSecurityEvent({
    event: ACCOUNT_CREATED_EVENT,
    door: created.door,
    subjectUserId: created.userId,
    // SCIM provisions on an organisation's behalf; every other door is the person.
    actor:
      created.door === 'scim' ? { kind: 'system' } : { kind: 'person', userId: created.userId },
    clientId: created.clientId ?? null,
    details: { contactProven: created.contactProven },
  });
}
