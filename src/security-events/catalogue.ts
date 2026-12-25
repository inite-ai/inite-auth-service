/**
 * The catalogue of security events: every event this server records about
 * who signed in, what was issued, what was refused and what an operator
 * changed. It is a type, so a name that is not listed here, or an event
 * without the fields its entry requires, does not compile.
 *
 * Never in an event: a token, a code, a secret, a password, a session id, a
 * cookie, or an e-mail address. A person is a user id; an address that has
 * no account yet is a hash and a domain (scrub.ts).
 */

/** Every way a person signs in. */
export type SignInDoor =
  | 'password'
  | 'password-reset'
  | 'email-code'
  | 'magic-link'
  | 'passkey'
  | 'wallet'
  | 'telegram'
  | 'federation'
  | 'saml';

/** Every way an account comes to exist. */
export type SignupDoor =
  'password' | 'email-code' | 'magic-link' | 'wallet' | 'telegram' | 'federation' | 'saml' | 'scim';

/**
 * Every door that asks whether an address may become an account's, or may be
 * proven as one: the sign-up ones, the change of address, and a reset link
 * that is the first proof of an address.
 */
export type EmailDoor = SignupDoor | 'email-change' | 'password-reset';

export type SecurityEventOutcome = 'success' | 'failure' | 'refused';

export type ActorKind =
  'person' | 'operator' | 'agent' | 'machine' | 'demo' | 'api_key' | 'system' | 'anonymous';

/** Who did it. An agent also says whose authority it used and under which grant. */
export interface SecurityEventActor {
  kind: ActorKind;
  userId?: string | null;
  clientId?: string | null;
  agentId?: string | null;
  onBehalfOfUserId?: string | null;
  grantId?: string | null;
}

export type DetailValue = string | number | boolean | null | string[];
export type SecurityEventDetails = Record<string, DetailValue | undefined>;

/** What every event may carry. Address, user agent and request id come from the request. */
interface Common {
  actor?: SecurityEventActor;
  /** Whose account it concerns. */
  subjectUserId?: string | null;
  /** The OAuth client involved. */
  clientId?: string | null;
  audience?: string | null;
  orgId?: string | null;
  /** A stable code (`account_disabled`, `rate_limited`), never free text. */
  reason?: string | null;
  /** Overrides the address of the current request (a caller that was handed one). */
  ip?: string | null;
  userAgent?: string | null;
  details?: SecurityEventDetails;
}

interface Target {
  targetType?: string | null;
  targetId?: string | null;
}

export type SecurityEvent =
  | (Common & { event: 'signin.succeeded'; door: SignInDoor })
  | (Common & { event: 'signin.refused'; door: SignInDoor; reason: string })
  | (Common & { event: 'account.created'; door: SignupDoor; subjectUserId: string })
  /** No account for this address, and none takes it: `details.emailDomain` says which domain, never whose mailbox. */
  | (Common & { event: 'signup.refused'; door: EmailDoor; reason: string })
  /** A challenge token (Turnstile) that did not verify; `details.codes` are the verifier's error codes. */
  | (Common & { event: 'challenge.failed'; reason: string; route: string })
  /** The verifier could not be reached; `details.letThrough` says whether the request went on. */
  | (Common & { event: 'challenge.unavailable'; reason: string; route: string })
  | (Common & { event: 'account.disabled'; subjectUserId: string })
  | (Common & { event: 'account.enabled'; subjectUserId: string })
  | (Common & { event: 'token.issued'; grant: string })
  | (Common & { event: 'token.refreshed' })
  | (Common & { event: 'token.revoked' })
  | (Common & { event: 'token.refused'; reason: string })
  | (Common & {
      event: 'token.scopes_withheld.no_organisation';
      subjectUserId: string;
      clientId: string;
    })
  | (Common & { event: 'consent.granted'; subjectUserId: string; clientId: string })
  | (Common & { event: 'consent.refused'; subjectUserId: string; clientId: string })
  | (Common & { event: 'consent.revoked'; subjectUserId: string; clientId: string })
  | (Common & { event: 'client.registered'; clientId: string; via: 'dcr' | 'admin' })
  | (Common & Target & { event: 'admin.action'; action: string; failed?: boolean })
  | (Common & { event: 'policy.refused'; reason: string; route: string })
  /** A passkey added to or removed from an account; `targetId` is the passkey's row. */
  | (Common & Target & { event: 'passkey.added'; door: 'passkey'; subjectUserId: string })
  | (Common & Target & { event: 'passkey.removed'; door: 'passkey'; subjectUserId: string })
  /** A passkey the account tried to add and the server did not accept. */
  | (Common & { event: 'passkey.refused'; door: 'passkey'; subjectUserId: string; reason: string })
  | (Common & { event: 'email.change_requested'; subjectUserId: string })
  /** A mailed verification code that matched nothing; `details.attempts` when an account was counted. */
  | (Common & { event: 'email.verification_failed'; reason: string })
  /** Too many wrong codes: what the account had pending no longer works. */
  | (Common & { event: 'email.code_burned'; subjectUserId: string })
  /** `details.kind`: `signup` (the account's own address) or `change` (a new one). */
  | (Common & { event: 'email.verified'; subjectUserId: string })
  | (Common & { event: 'rate_limit.hit'; bucket: string })
  /** An audit-trail entry that has no catalogue event of its own yet (audit-mapping.ts). */
  | (Common & { event: 'audit.recorded'; name: string; failed?: boolean });

export type SecurityEventName = SecurityEvent['event'];

interface EventMeta {
  outcome: SecurityEventOutcome;
  /**
   * `change`: something about an account, a client or the configuration
   * changed. `volume`: sign-ins, tokens and refusals, of which there are many.
   * Each class has its own retention (security-events.retention.ts).
   */
  class: 'change' | 'volume';
  /** A flood of these is written a few times a minute per network, and counted always. */
  sampled?: boolean;
}

export const SECURITY_EVENTS: Record<SecurityEventName, EventMeta> = {
  'signin.succeeded': { outcome: 'success', class: 'volume' },
  'signin.refused': { outcome: 'refused', class: 'volume' },
  'account.created': { outcome: 'success', class: 'change' },
  'signup.refused': { outcome: 'refused', class: 'volume', sampled: true },
  'challenge.failed': { outcome: 'refused', class: 'volume', sampled: true },
  'challenge.unavailable': { outcome: 'failure', class: 'volume', sampled: true },
  'account.disabled': { outcome: 'success', class: 'change' },
  'account.enabled': { outcome: 'success', class: 'change' },
  'token.issued': { outcome: 'success', class: 'volume' },
  'token.refreshed': { outcome: 'success', class: 'volume' },
  'token.revoked': { outcome: 'success', class: 'volume' },
  'token.refused': { outcome: 'refused', class: 'volume' },
  'token.scopes_withheld.no_organisation': { outcome: 'refused', class: 'volume' },
  'consent.granted': { outcome: 'success', class: 'change' },
  'consent.refused': { outcome: 'refused', class: 'change' },
  'consent.revoked': { outcome: 'success', class: 'change' },
  'client.registered': { outcome: 'success', class: 'change' },
  'admin.action': { outcome: 'success', class: 'change' },
  'policy.refused': { outcome: 'refused', class: 'volume', sampled: true },
  'passkey.added': { outcome: 'success', class: 'change' },
  'passkey.removed': { outcome: 'success', class: 'change' },
  'passkey.refused': { outcome: 'refused', class: 'volume' },
  'email.change_requested': { outcome: 'success', class: 'change' },
  'email.verification_failed': { outcome: 'failure', class: 'volume' },
  'email.code_burned': { outcome: 'refused', class: 'change' },
  'email.verified': { outcome: 'success', class: 'change' },
  'rate_limit.hit': { outcome: 'refused', class: 'volume', sampled: true },
  'audit.recorded': { outcome: 'success', class: 'change' },
};

export const SECURITY_EVENT_NAMES = Object.keys(SECURITY_EVENTS) as SecurityEventName[];

export const VOLUME_EVENT_NAMES = SECURITY_EVENT_NAMES.filter(
  (name) => SECURITY_EVENTS[name].class === 'volume',
);

/** The row an event becomes: the columns of `security_events`, and the fields of its log line. */
export interface SecurityEventRecord {
  event: SecurityEventName;
  outcome: SecurityEventOutcome;
  reason: string | null;
  door: string | null;
  actorKind: ActorKind;
  actorUserId: string | null;
  actorClientId: string | null;
  actorAgentId: string | null;
  onBehalfOfUserId: string | null;
  grantId: string | null;
  subjectUserId: string | null;
  targetType: string | null;
  targetId: string | null;
  orgId: string | null;
  clientId: string | null;
  audience: string | null;
  ip: string | null;
  ipNet: string | null;
  uaHash: string | null;
  requestId: string | null;
  details: Record<string, unknown> | null;
}
