/**
 * Input contract for OAuthService.createAuthorizationCode. Grouped into a
 * single typed object so the method stays within the max-params gate and so
 * callers name each field at the call site.
 */
export interface CreateAuthorizationCodeInput {
  userId: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  /** OIDC nonce (core §3.1.2.1) — round-tripped into the id_token at /token. */
  nonce?: string;
  /** Achieved acr to persist on the code (see StepUpService). */
  acrValues?: string;
  /** RFC 8176 authentication methods used for this session. */
  amr?: string[];
  /** When the session's last passkey ceremony completed (sessionAuthn), if any. */
  passkeyAt?: Date;
  /**
   * RFC 8707 Resource Indicator captured at /authorize. Persisted on the
   * code and, at /token, bound to the access token's `aud` (validated
   * against the client's allowedAudiences).
   */
  resource?: string;
  /**
   * RFC 9396 raw `authorization_details` JSON string captured at /authorize or
   * /par. Validated + persisted in createAuthorizationCode.
   */
  authorizationDetails?: string;
  /** Customer-lane org hint (slug) from /authorize or create-code; see customer-lane.ts. */
  organization?: string;
  /** The customer-lane marker ('1'): only then does the hint make a customer. */
  customer?: string;
}
