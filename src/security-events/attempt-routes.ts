import snapshot from '../access/access-policy.snapshot.json';
import type { SecurityEventName, SignInDoor } from './catalogue';

/**
 * What one handler's outcome is recorded as.
 *
 * `signIn`: the handler lets a person in; success is read from the session
 * (sign-in-events.interceptor.ts) and is `signin.succeeded`, refusal
 * `signin.refused`. Otherwise `ok` is the event of a call that went through
 * (absent when a more specific event is written where it happens) and
 * `refused` the event of one that did not: a 4xx, or a call the handler
 * answered as usual while noting a reason (attempt.ts).
 */
export interface AttemptRoute {
  door?: string;
  signIn?: boolean;
  /** Binds no browser session: returning at all is the sign-in. */
  sessionless?: boolean;
  ok?: SecurityEventName;
  refused?: SecurityEventName;
  /** `details.kind` / `details.action` / `details.scope` of both events. */
  kind?: string;
  action?: string;
  scope?: string;
}

const signIn = (door: SignInDoor, more: Partial<AttemptRoute> = {}): AttemptRoute => ({
  door,
  signIn: true,
  ...more,
});
const challenge = (door: string): AttemptRoute => ({
  door,
  ok: 'signin.challenge_issued',
  refused: 'signin.challenge_refused',
});
const credential = (kind: string, action: string, ok = true): AttemptRoute => ({
  kind,
  action,
  ...(ok ? { ok: 'credential.changed' as const } : {}),
  refused: 'credential.change_refused',
});
const stepUp = (kind: string): AttemptRoute => ({
  kind,
  ok: 'step_up.succeeded',
  refused: 'step_up.refused',
});

/**
 * Every handler where a credential is presented, asked for or changed, by
 * `Controller.handler`. A test resolves each key to a route of the access
 * snapshot, so a renamed handler fails the suite, and lists the credential
 * routes that are not here.
 */
export const ATTEMPT_ROUTES: Readonly<Record<string, AttemptRoute>> = {
  // Sign-in and sign-up
  'AuthController.registerWithPassword': { door: 'password', refused: 'signup.refused' },
  'AuthController.loginWithPassword': signIn('password'),
  'AuthController.sendMagicLink': challenge('magic-link'),
  'AuthController.verifyMagicLink': signIn('magic-link'),
  'AuthController.requestPasswordReset': {
    ok: 'password_reset.requested',
    refused: 'password_reset.refused',
  },
  'AuthController.resetPassword': signIn('password-reset'),
  'OtpController.requestLogin': challenge('email-code'),
  'OtpController.verifyLogin': signIn('email-code'),
  'PasskeyController.generateAuthenticationOptions': challenge('passkey'),
  'PasskeyController.verifyAuthentication': signIn('passkey'),
  'WalletAuthController.challenge': challenge('wallet'),
  'WalletAuthController.verify': signIn('wallet'),
  'TelegramAuthController.callback': signIn('telegram'),
  'TelegramAuthController.webapp': signIn('telegram', { sessionless: true }),
  'FederationController.callback': signIn('federation'),
  'SamlController.acs': signIn('saml'),
  // A second proof inside a session
  'OtpController.requestMfa': challenge('mfa-code'),
  'OtpController.verifyMfa': stepUp('step-up'),
  'PasskeyStepUpController.verify': stepUp('passkey'),
  // Success is written where the session is raised: a right code with no session to raise is not a step-up.
  'TwoFactorStepUpController.verify': { kind: 'totp', refused: 'step_up.refused' },
  // Credentials of an account
  'IdentityController.changePassword': credential('password', 'changed'),
  // Success is `email.change_requested` / `email.verified`, written where it happens.
  'IdentityController.changeEmail': credential('email', 'change_requested', false),
  'IdentityController.cancelEmailChange': credential('email', 'change_cancelled'),
  'IdentityController.resendEmailVerification': credential('email', 'verification_resent', false),
  'IdentityController.verifyEmail': { refused: 'email.verification_failed' },
  'IdentityController.enable2FA': credential('totp', 'enabled'),
  'IdentityController.disable2FA': credential('totp', 'disabled'),
  'IdentityController.regenerateBackupCodes': credential('backup-codes', 'regenerated'),
  'IdentityController.linkWallet': credential('wallet', 'linked'),
  'IdentityController.linkTonWallet': credential('wallet', 'linked'),
  'IdentityController.unlinkWallet': credential('wallet', 'unlinked'),
  // Success is `passkey.added` / `passkey.removed`, and a ceremony the server
  // did not accept `passkey.refused`, written where they happen.
  'PasskeyController.verifyRegistration': credential('passkey', 'added', false),
  'PasskeyController.deletePasskey': credential('passkey', 'removed', false),
  'TelegramLinkController.link': credential('telegram', 'linked'),
  'TelegramLinkController.unlink': credential('telegram', 'unlinked'),
  // Sessions
  'SessionController.revokeSession': { ok: 'session.revoked', scope: 'one' },
  'SessionController.revokeAllSessions': { ok: 'session.revoked', scope: 'all' },
  // Device flow (RFC 8628)
  'OAuthRequestController.deviceAuthorization': {
    ok: 'device.code_requested',
    refused: 'device.refused',
  },
  'OAuthRequestController.deviceVerify': { refused: 'device.refused' },
  'OAuthDeviceApprovalController.approve': { ok: 'device.approved', refused: 'device.refused' },
};

/** `POST /v1/auth/otp/request` → `email-code`: the door of a route, for a refusal a guard made before the handler. */
export const ATTEMPT_ROUTE_DOORS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(snapshot as Record<string, { handler: string }>)
    .map(([route, { handler }]) => [route, ATTEMPT_ROUTES[handler]?.door] as const)
    .filter((entry): entry is readonly [string, string] => typeof entry[1] === 'string'),
);
