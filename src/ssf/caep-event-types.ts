/**
 * CAEP / RISC event-type URIs (OpenID Shared Signals Framework). Used as the
 * key in a SET's `events` claim and as the subscription identifier on a stream.
 */
export const CAEP_EVENTS = {
  sessionRevoked: 'https://schemas.openid.net/secevent/caep/event-type/session-revoked',
  credentialChange: 'https://schemas.openid.net/secevent/caep/event-type/credential-change',
  tokenClaimsChange: 'https://schemas.openid.net/secevent/caep/event-type/token-claims-change',
  accountDisabled: 'https://schemas.openid.net/secevent/risc/event-type/account-disabled',
  // An operator gave the account back. A receiver that only ends access
  // (a deny-list, revoked keys) has nothing to undo and may ignore it.
  accountEnabled: 'https://schemas.openid.net/secevent/risc/event-type/account-enabled',
  // The account and its data are gone for good. Receivers that keep a local
  // shadow of the user (e.g. inite.studio) delete it on this.
  accountPurged: 'https://schemas.openid.net/secevent/risc/event-type/account-purged',
} as const;

export type CaepEventType = (typeof CAEP_EVENTS)[keyof typeof CAEP_EVENTS];

export const ALL_CAEP_EVENTS: string[] = Object.values(CAEP_EVENTS);

/** SSF stream verification event (RFC-adjacent OpenID SSF). */
export const SSF_VERIFICATION_EVENT =
  'https://schemas.openid.net/secevent/ssf/event-type/verification';
