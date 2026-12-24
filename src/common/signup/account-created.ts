import { Logger } from '@nestjs/common';

/** Every way an account comes to exist. */
export type SignupDoor =
  | 'password'
  | 'email-code'
  | 'magic-link'
  | 'wallet'
  | 'telegram'
  | 'federation'
  | 'saml'
  | 'scim';

export interface AccountCreated {
  door: SignupDoor;
  userId: string;
  /** The OAuth client the sign-in was for, when the door knows it. */
  clientId?: string | null;
  /** Whether the account starts with a contact address somebody proved or vouched for. */
  contactProven: boolean;
}

/** The one prefix every account creation is logged under. */
export const ACCOUNT_CREATED_EVENT = 'account.created';

const logger = new Logger('AccountCreated');

/**
 * One line per account created, the same shape from every door: which door,
 * for which client if known, and whether a contact was proven. No address
 * of any kind is in it: the user id is the only reference.
 */
export function logAccountCreated(created: AccountCreated): void {
  logger.log(
    `${ACCOUNT_CREATED_EVENT} ${JSON.stringify({
      door: created.door,
      userId: created.userId,
      clientId: created.clientId ?? null,
      contactProven: created.contactProven,
    })}`,
  );
}
