import type { SignInDoor } from './catalogue';

export interface SignInRoute {
  door: SignInDoor;
  /**
   * The handler answers with a code or a token and binds no browser session,
   * so its returning at all is the sign-in.
   */
  sessionless?: boolean;
}

/**
 * The handlers that complete a sign-in, by `Controller.handler`, and the
 * door each one is. The interceptor reads it; a test resolves every key to a
 * real handler, so a renamed handler fails the suite, not the record.
 *
 * A handler is listed when it is where a person is let in: the second step
 * of a ceremony (`verify`, `callback`), never the step that only starts one.
 */
export const SIGN_IN_ROUTES: Readonly<Record<string, SignInRoute>> = {
  'AuthController.registerWithPassword': { door: 'password' },
  'AuthController.loginWithPassword': { door: 'password' },
  'AuthController.verifyMagicLink': { door: 'magic-link' },
  'AuthController.resetPassword': { door: 'password-reset' },
  'PasskeyController.verifyAuthentication': { door: 'passkey' },
  'OtpController.verifyLogin': { door: 'email-code' },
  'WalletAuthController.verify': { door: 'wallet' },
  'TelegramAuthController.callback': { door: 'telegram' },
  'TelegramAuthController.webapp': { door: 'telegram', sessionless: true },
  'FederationController.callback': { door: 'federation' },
  'SamlController.acs': { door: 'saml' },
};
