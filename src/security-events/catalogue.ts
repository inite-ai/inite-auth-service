/**
 * The catalogue of security events: every event this server records about
 * who signed in, what was issued, what was refused and what an operator
 * changed. It is a type, so a name that is not listed here, or an event
 * without the fields its entry requires, does not compile.
 *
 * Never in an event: a token, a code, a secret, a password, a session id, a
 * cookie, or an e-mail address. A person is a user id; an address that has
 * no account yet is a keyed hash and a domain (identifier-hash.ts).
 *
 * A `reason` is one of the closed set in common/problem/refusal-reasons.ts:
 * whatever a caller passes is brought to it when the row is built
 * (reasons.ts), so the column and the metric label stay bounded.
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

/**
 * What a challenge (a code, a link, a passkey or wallet challenge) is asked for at.
 * `totp`: the second step of a sign-in was opened for an account with two-factor on;
 * `details.firstFactor` is the door whose first factor succeeded.
 */
export type ChallengeDoor = 'email-code' | 'magic-link' | 'passkey' | 'wallet' | 'mfa-code' | 'totp';

/** Which credential of an account an event is about. */
export type CredentialKind =
  | 'password'
  | 'email'
  | 'passkey'
  | 'totp'
  | 'backup-codes'
  | 'wallet'
  | 'telegram'
  | 'step-up';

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

/** An event taken from an audit call: its target, and whether the audited action failed. */
interface Audited extends Target {
  failed?: boolean;
}

/** What `token.introspected` records beside the caller and the token's client. */
export type IntrospectionEventDetails = {
  result: 'active' | 'inactive';
  /** Why the answer is what it is: a closed code (oauth/introspection-decision.ts). */
  verdict: string;
  /** The kind of token asked about (tokens/token-kinds.ts), `api_key` or `unknown`. */
  issuedKind: string;
  issuedTo: string | null;
  callerClientId: string;
  /** The token's audience includes the caller. */
  audienceMatch: boolean;
  /** The token was issued to the caller. */
  clientMatch: boolean;
  /** The caller rule's mode when the answer was given. */
  mode: string;
};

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
  /**
   * A token request that was refused. For a person's grant
   * (authorization_code, refresh_token, device_code) `details.grant` names
   * it, `clientId` is the client that authenticated and `subjectUserId` the
   * account, once the server knew whose grant it was (token-refusal.ts).
   */
  | (Common & { event: 'token.refused'; reason: string })
  /**
   * RFC 7662: a client asked about a token and was answered. `actor` is the
   * caller, `clientId` the client the token was issued to; `details` holds the
   * answer and whether the token names the caller.
   */
  | (Common & { event: 'token.introspected'; details: IntrospectionEventDetails })
  | (Common & {
      event: 'token.scopes_withheld.no_organisation';
      subjectUserId: string;
      clientId: string;
    })
  | (Common & { event: 'consent.granted'; subjectUserId: string; clientId: string })
  | (Common & { event: 'consent.refused'; subjectUserId: string; clientId: string })
  | (Common & { event: 'consent.revoked'; subjectUserId: string; clientId: string })
  | (Common & { event: 'client.registered'; clientId: string; via: 'dcr' | 'admin' | 'metadata_document' })
  /** A client_id URL whose metadata document was not accepted: `reason`, and `details.host` only. */
  | (Common & { event: 'client.metadata.refused'; reason: string })
  /**
   * The metadata document of a client_id URL could not be reached, and the
   * one this server accepted last was used past its cache lifetime.
   * `details.host` only, and `details.pastSeconds`, how far past. Written at
   * most once every ten minutes per client while it lasts.
   */
  | (Common & { event: 'client.metadata.stale_served'; details: { host: string; pastSeconds: number } })
  /**
   * A client that authenticates with its key (`private_key_jwt`) published a
   * metadata document that no longer declares it. The document was refused
   * and the stored client left as it was. `details.host` is the host of the
   * client_id URL, `details.from` and `details.to` the stored method and the
   * one the document declared. Written once an hour per client while it lasts.
   */
  | (Common & {
      event: 'client.auth_method.downgrade_refused';
      details: { host: string; from: string; to: string };
    })
  | (Common & Target & { event: 'admin.action'; action: string; failed?: boolean })
  /**
   * A runtime setting was set or reset; `targetId` is its key. `details.old`
   * and `details.new` are the effective values before and after. A setting
   * that holds a secret has neither: `details.value` is `changed`.
   */
  | (Common & { event: 'setting.changed'; targetType: 'setting'; targetId: string })
  /**
   * An OAuth client was changed by an operator. `details.fields` names what
   * was sent; `details.old` and `details.new` hold the security-relevant
   * ones (redirects, scopes, grants, audiences, `active`, the first-party
   * and operator marks, the authentication method) as `field=value` lists.
   */
  | (Common & Audited & { event: 'client.updated'; clientId: string })
  /** The kill switch (admin/client-suspension.service.ts): what was revoked is in `details`. */
  | (Common & Audited & { event: 'client.suspended' | 'client.resumed'; clientId: string })
  | (Common & Audited & { event: 'client.secret_rotated' | 'client.deleted'; clientId: string })
  /** Self-registered clients nobody used were removed by the sweep: `details.count`, `details.clientIds`. */
  | (Common & { event: 'client.reaped' })
  | (Common & Audited & { event: 'api_key.created' | 'api_key.revoked' })
  /** The platform roles of an account (`user`, `admin`, `superadmin`): `details.old`, `details.new`. */
  | (Common & { event: 'privilege.platform_role_changed'; subjectUserId: string })
  /** A role a service grants or takes at its own door (partner roles): `details.old`, `details.new`. */
  | (Common & { event: 'privilege.service_role_changed'; subjectUserId: string })
  /** Membership of an application organisation, written by the product that owns it. */
  | (Common &
      Audited & { event: 'membership.added' | 'membership.removed' | 'membership.role_changed' })
  | (Common & Audited & { event: 'org.owner_transferred' })
  /** `details.cause`: `operator`, `unverified_expired`. */
  | (Common & { event: 'account.deleted' })
  /**
   * Too many wrong passwords: the account refuses sign-in until `details.lockoutUntil`.
   * With `details.factor: 'second'`, too many wrong second-factor codes: the second step is held until then.
   */
  | (Common & { event: 'account.locked'; subjectUserId: string })
  /** A rotated refresh token was presented again: the family it belongs to was revoked. */
  | (Common & { event: 'token.refresh.reuse_detected' })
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
  | (Common & { event: 'rate_limit.hit'; bucket: string; door?: string })
  /** A code, a link or a challenge was asked for and given (or, for mail, handed to the mailer). */
  | (Common & { event: 'signin.challenge_issued'; door: ChallengeDoor })
  /** It was asked for and not given; the caller may have been answered as on success. */
  | (Common & { event: 'signin.challenge_refused'; door: ChallengeDoor; reason: string })
  | (Common & { event: 'password_reset.requested' })
  | (Common & { event: 'password_reset.refused'; reason: string })
  /** A credential of an account was added, replaced or removed. `details.kind` says which. */
  | (Common & { event: 'credential.changed'; subjectUserId: string; kind: CredentialKind })
  | (Common & { event: 'credential.change_refused'; kind: CredentialKind; reason: string })
  /** A second proof inside a session (a code, a passkey) was accepted or not. */
  | (Common & { event: 'step_up.succeeded'; kind: CredentialKind })
  | (Common & { event: 'step_up.refused'; kind: CredentialKind; reason: string })
  /** Sessions of an account were ended: `details.scope` is `one` or `all`. */
  | (Common & { event: 'session.revoked'; subjectUserId: string })
  | (Common & { event: 'device.code_requested' })
  | (Common & { event: 'device.approved'; subjectUserId: string })
  | (Common & { event: 'device.refused'; reason: string })
  /**
   * A count over these events passed a threshold an operator set
   * (alert-rules.ts): `details` holds the rule, the count, the threshold and
   * the window, and what the count is about (an account, or a mailbox as its
   * keyed hash). Written by the server itself, once per wave.
   */
  | (Common & { event: 'security.alert'; rule: string })
  /**
   * The server disabled an account an alert was about, because nobody had
   * proven a contact for it (account-auto-suspension.ts): `details` holds the
   * rule and its counts. An operator gives the account back (`account.enabled`).
   */
  | (Common & { event: 'account.suspended'; rule: string; subjectUserId: string })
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
  /**
   * How many of these are written per minute for one event, door and network
   * (/24 or /64). Past it they are counted on /metrics and not written: a
   * flood from one network cannot fill the table. Absent: every one is written.
   */
  sampled?: number;
  /**
   * With `sampled`: only these reasons are held to it, the ones a caller can
   * produce without holding anything; every other reason is always written.
   */
  sampledReasons?: readonly string[];
  /**
   * The event is about an attempt on an account: it takes the identifier
   * hash, the mail domain and the account from what the request noted
   * (attempt.ts) when it does not carry them itself.
   */
  attempt?: boolean;
}

/** Refusals a guard or a limit makes: what a flood consists of. */
const FLOOD = 10;
/** One per request at the per-address limits of the doors; a whole network past this is a flood. */
const ATTEMPTS = 120;
/**
 * A grant refused for what anybody can send: a code, a refresh token or a
 * device code nobody issued, a request with a parameter missing. A replayed
 * code, a wrong verifier or a disabled account takes a real grant to produce
 * and is always written.
 */
const GUESSED_GRANT = ['invalid_grant', 'invalid_request'] as const;

export const SECURITY_EVENTS: Record<SecurityEventName, EventMeta> = {
  'signin.succeeded': { outcome: 'success', class: 'volume', attempt: true },
  'signin.refused': { outcome: 'refused', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'account.created': { outcome: 'success', class: 'change', attempt: true },
  'signup.refused': { outcome: 'refused', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'challenge.failed': { outcome: 'refused', class: 'volume', attempt: true, sampled: FLOOD },
  'challenge.unavailable': { outcome: 'failure', class: 'volume', sampled: FLOOD },
  'account.disabled': { outcome: 'success', class: 'change' },
  'account.enabled': { outcome: 'success', class: 'change' },
  'token.issued': { outcome: 'success', class: 'volume' },
  'token.refreshed': { outcome: 'success', class: 'volume' },
  'token.revoked': { outcome: 'success', class: 'volume' },
  'token.introspected': { outcome: 'success', class: 'volume' },
  'token.refused': {
    outcome: 'refused',
    class: 'volume',
    sampled: ATTEMPTS,
    sampledReasons: GUESSED_GRANT,
  },
  'token.scopes_withheld.no_organisation': { outcome: 'refused', class: 'volume' },
  'consent.granted': { outcome: 'success', class: 'change' },
  'consent.refused': { outcome: 'refused', class: 'change' },
  'consent.revoked': { outcome: 'success', class: 'change' },
  'client.registered': { outcome: 'success', class: 'change' },
  'admin.action': { outcome: 'success', class: 'change' },
  'setting.changed': { outcome: 'success', class: 'change' },
  'client.updated': { outcome: 'success', class: 'change' },
  'client.metadata.refused': { outcome: 'refused', class: 'volume', sampled: FLOOD },
  'client.metadata.stale_served': { outcome: 'success', class: 'change' },
  'client.auth_method.downgrade_refused': { outcome: 'refused', class: 'change' },
  'client.suspended': { outcome: 'success', class: 'change' },
  'client.resumed': { outcome: 'success', class: 'change' },
  'client.secret_rotated': { outcome: 'success', class: 'change' },
  'client.deleted': { outcome: 'success', class: 'change' },
  'client.reaped': { outcome: 'success', class: 'change' },
  'api_key.created': { outcome: 'success', class: 'change' },
  'api_key.revoked': { outcome: 'success', class: 'change' },
  'privilege.platform_role_changed': { outcome: 'success', class: 'change' },
  'privilege.service_role_changed': { outcome: 'success', class: 'change' },
  'membership.added': { outcome: 'success', class: 'change' },
  'membership.removed': { outcome: 'success', class: 'change' },
  'membership.role_changed': { outcome: 'success', class: 'change' },
  'org.owner_transferred': { outcome: 'success', class: 'change' },
  'account.deleted': { outcome: 'success', class: 'change' },
  'account.locked': { outcome: 'refused', class: 'change' },
  'token.refresh.reuse_detected': { outcome: 'refused', class: 'volume' },
  'policy.refused': { outcome: 'refused', class: 'volume', sampled: FLOOD },
  'passkey.added': { outcome: 'success', class: 'change' },
  'passkey.removed': { outcome: 'success', class: 'change' },
  'passkey.refused': { outcome: 'refused', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'email.change_requested': { outcome: 'success', class: 'change' },
  'email.verification_failed': { outcome: 'failure', class: 'volume', attempt: true },
  'email.code_burned': { outcome: 'refused', class: 'change' },
  'email.verified': { outcome: 'success', class: 'change' },
  'rate_limit.hit': { outcome: 'refused', class: 'volume', attempt: true, sampled: FLOOD },
  'signin.challenge_issued': { outcome: 'success', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'signin.challenge_refused': { outcome: 'refused', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'password_reset.requested': { outcome: 'success', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'password_reset.refused': { outcome: 'refused', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'credential.changed': { outcome: 'success', class: 'change', attempt: true },
  'credential.change_refused': { outcome: 'refused', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'step_up.succeeded': { outcome: 'success', class: 'volume', attempt: true },
  'step_up.refused': { outcome: 'refused', class: 'volume', attempt: true, sampled: ATTEMPTS },
  'session.revoked': { outcome: 'success', class: 'change' },
  'device.code_requested': { outcome: 'success', class: 'volume', sampled: ATTEMPTS },
  'device.approved': { outcome: 'success', class: 'change' },
  'device.refused': { outcome: 'refused', class: 'volume', sampled: ATTEMPTS },
  'security.alert': { outcome: 'failure', class: 'change' },
  'account.suspended': { outcome: 'success', class: 'change' },
  'audit.recorded': { outcome: 'success', class: 'change' },
};

export const SECURITY_EVENT_NAMES = Object.keys(SECURITY_EVENTS) as SecurityEventName[];

export const VOLUME_EVENT_NAMES = SECURITY_EVENT_NAMES.filter(
  (name) => SECURITY_EVENTS[name].class === 'volume',
);

/** Every event about an attempt on a credential, whatever its outcome. */
export const ATTEMPT_EVENT_NAMES = SECURITY_EVENT_NAMES.filter(
  (name) => SECURITY_EVENTS[name].attempt === true,
);

/** The attempts that were not let through: what a burst is counted in. */
export const REFUSED_ATTEMPT_EVENT_NAMES = ATTEMPT_EVENT_NAMES.filter(
  (name) => SECURITY_EVENTS[name].outcome !== 'success',
);

/** Everything that was refused or failed, attempts and the rest (tokens, policy, limits). */
export const REFUSAL_EVENT_NAMES = SECURITY_EVENT_NAMES.filter(
  (name) => SECURITY_EVENTS[name].outcome !== 'success' && name !== 'security.alert',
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
