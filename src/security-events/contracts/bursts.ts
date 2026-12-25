/**
 * What the operator's burst questions answer with. A mailbox is its keyed
 * hash and its domain (identifier-hash.ts), an account is its id: no address
 * of a person is in any of these.
 *
 * "Addresses" are distinct client addresses, an IPv6 one counted as its /64:
 * one device changes its address inside a /64 by itself.
 */
export interface BurstScope {
  /** Rows at or after this moment are counted. */
  since: Date;
  /** At most this many rows come back, largest first. */
  limit: number;
  /** Only rows whose count reaches this. */
  min: number;
}

/** A network (/24 or /64) or one address, by the attempts from it that were refused. */
export interface SourceBurst {
  source: string;
  refused: number;
  addresses: number;
  /** Distinct mailboxes and wallets it tried, by keyed hash. */
  identifiers: number;
  /** Distinct existing accounts it tried. */
  accounts: number;
  lastAt: Date;
}

/** One mailbox (or wallet), by the distinct addresses that tried it. */
export interface MailboxBurst {
  identifierHash: string;
  identifierKind: string | null;
  emailDomain: string | null;
  /** The account that has it, when one does. */
  subjectUserId: string | null;
  addresses: number;
  networks: number;
  attempts: number;
  refused: number;
  lastAt: Date;
}

/** An account created lately, by the distinct addresses it signed in from. */
export interface NewAccountBurst {
  subjectUserId: string;
  createdAt: Date;
  addresses: number;
  networks: number;
  signIns: number;
  lastAt: Date;
}

/** An existing account, by the attempts on it that were refused. */
export interface AccountRefusals {
  subjectUserId: string;
  refused: number;
  addresses: number;
  networks: number;
  doors: string[];
  reasons: string[];
  lastAt: Date;
}

/** A signed-in account, by the times a limit refused a request it made itself. */
export interface AccountLimitHits {
  subjectUserId: string;
  refused: number;
  addresses: number;
  /** Which limits: `details.bucket` of the `rate_limit.hit` events. */
  buckets: string[];
  lastAt: Date;
}

/** A signed-in account, by the times it was refused on the admin routes. */
export interface AccountAdminRefusals {
  subjectUserId: string;
  /** Refusals on admin routes, the admin page's own probe left out. */
  refused: number;
  /** Of those, on routes that change a privilege. */
  privilegedWrites: number;
  addresses: number;
  routes: string[];
  lastAt: Date;
}

/** Refusals of one event at one door for one reason. */
export interface RefusalBreakdown {
  event: string;
  door: string | null;
  reason: string | null;
  refused: number;
  addresses: number;
  networks: number;
}

/** Sign-ups of everyone together: accounts created and sign-ups refused. */
export interface SignupBurst {
  addresses: number;
  networks: number;
  attempts: number;
  created: number;
}
