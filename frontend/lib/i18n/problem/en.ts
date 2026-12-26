/**
 * What a refusal of the API says to a person: one sentence per problem code
 * (src/common/problem/problem-codes.ts, /docs/problems), naming what happened
 * and what to do next. lib/problem-text.ts picks the sentence;
 * test/frontend-problem-text.spec.ts holds that every code of the server has
 * one here and in every other language.
 */
export const enProblem = {
  'problem.validation_failed': 'Some fields are not filled in correctly. Check them and try again.',
  'problem.validation_failed.fields': 'Check and correct: {fields}.',
  'problem.invalid_request': 'The request was not accepted. Check what you entered and try again.',
  'problem.invalid_code': 'This code or link is wrong, has expired or was already used. Request a new one.',
  'problem.proof_failed': 'The confirmation from your device was not accepted or came too late. Start again.',
  'problem.password_breached': 'This password appears in {count} known data breaches. Choose a different one.',
  'problem.password_breached.unknown': 'This password appears in known data breaches. Choose a different one.',
  'problem.blocked_domain': 'This email address cannot be used here. Use another address.',
  'problem.email_unverified':
    'This email address is not confirmed yet. Open the link in the message we sent you, or sign up again to get a new one.',
  'problem.bad_credentials': 'Wrong email or password. Check them and try again, or reset your password.',
  'problem.unauthenticated': 'Your session has ended. Sign in again.',
  'problem.insufficient_user_authentication': 'This needs a recent sign-in. Sign in again and repeat the action.',
  'problem.forbidden': 'You do not have access to this. If you should, ask your administrator.',
  'problem.insufficient_scope': 'This sign-in is not allowed to do that. Sign in again and try once more.',
  'problem.account_disabled': 'This account is disabled. Write to {support} to restore access.',
  'problem.challenge_failed': 'The check that you are a person was not completed. Complete it and try again.',
  'problem.passkey_step_up_required': 'Confirm with your passkey to continue.',
  'problem.signup_disabled':
    'New accounts cannot be created this way. Sign in to an existing account, or choose another way to sign up.',
  'problem.not_found': 'Not found: it may already be removed. Refresh the page.',
  'problem.method_not_allowed': 'This action is not available here.',
  'problem.conflict': 'This clashes with what is already saved. Refresh the page and try again.',
  'problem.gone': 'This is no longer available.',
  'problem.payload_too_large': 'That is too much to send at once. Shorten it and try again.',
  'problem.unsupported_media_type': 'The page sent something the server does not accept. Refresh the page and try again.',
  'problem.unprocessable': 'This could not be carried out as entered. Check what you entered and try again.',
  'problem.rate_limited': 'Too many attempts. Wait a minute and try again.',
  'problem.rate_limited.when': 'Too many attempts. Try again {when}.',
  'problem.signup_limited':
    'New sign-ups are paused for a short while. Try again later, or sign in if you already have an account.',
  'problem.internal': 'Something failed on our side. Try again in a moment; if it keeps happening, write to {support}.',
  'problem.bad_gateway': 'The service is not answering right now. Try again in a moment.',
  'problem.challenge_unavailable': 'The check that you are a person cannot be verified right now. Try again in a moment.',
  'problem.unavailable': 'The service is not available right now. Try again in a moment.',
  'problem.timeout': 'The service took too long to answer. Try again in a moment.',
  'problem.unknown': 'That did not go through (code: {code}). Try again; if it keeps happening, write to {support}.',

  // A refusal whose code is broader than what the server's text says.
  'problem.detail.codeAttempts': 'Too many wrong codes. Request a new code.',
  'problem.detail.password': 'That password is not right. Try again.',
  'problem.detail.passwordRules': 'The password needs at least 8 characters, a capital letter and a digit.',
  'problem.detail.emailTaken': 'That address already belongs to another account. Use a different one.',
  'problem.detail.lastWayIn':
    'This is the only way into the account. Add an email address, a password or a passkey first, then remove it.',
  'problem.second_factor_required':
    'This account signs in with a second step, and this way of signing in cannot ask for it. Sign in with your password or a passkey on the sign-in page.',
  'problem.detail.secondStepGone':
    'This sign-in is no longer waiting for a code. Sign in again.',
  'problem.detail.totpNotSetUp':
    'Two-factor sign-in is not set up on this account.',
  'problem.detail.totp': 'That code is not right. Check the authenticator app and enter the current code.',
  'problem.detail.walletTaken': 'This wallet is already linked to another account.',
  'problem.detail.passkeyTaken': 'This passkey is already registered.',
  'problem.detail.passkeyOnlyWay':
    'This passkey is the only way into the account. Add an email address, a password or another passkey first.',
  'problem.detail.passkeyExpired': 'The passkey request expired or was already used. Try again.',
  'problem.detail.passkeyUnverified': 'The passkey could not be verified. Try again, or sign in another way.',
  'problem.detail.passkeyNotSaved': 'The passkey could not be saved. Try again.',
  'problem.detail.sameBrowser': 'Open this link in the browser where you are signed in to the account.',
  'problem.detail.deviceCode': 'This code was not found or has expired. Check it, or start again on the device.',
  'problem.detail.passkeyUnknown':
    'This passkey is not registered for sign-in here. Sign in with an email code, then add a passkey in account settings.',
  'problem.detail.passkeyCounter':
    'This passkey was refused: its use counter went backwards, which happens when a copy of the authenticator is in use. Sign in another way and remove it.',

  // Names of fields in a validation refusal.
  'problem.field.email': 'email address',
  'problem.field.password': 'password',
  'problem.field.name': 'name',
  'problem.field.code': 'code',

  // A passkey prompt that did not finish (lib/passkey-messages.ts).
  'passkey.closed.signin':
    'No passkey was used: the prompt was closed or timed out, or this device has no passkey for this site. Try again, or sign in with an email code.',
  'passkey.closed.create': 'The passkey was not created: the prompt was closed or timed out. Try again.',
  'passkey.closed.confirm': 'Not confirmed: the prompt was closed or timed out. Try again.',
  'passkey.failed.signin': 'Passkey sign-in failed. Try again, or sign in another way.',
  'passkey.failed.create': 'The passkey was not created. Try again.',
  'passkey.failed.confirm': 'Passkey confirmation failed. Try again.',
  'passkey.exists': 'This device already has a passkey for this account.',
  'passkey.insecureAddress': 'Passkeys cannot be used on this address.',
  'passkey.deviceUnsupported':
    'This device cannot create the kind of passkey this site needs (one protected by a screen lock, PIN or biometrics).',
  'passkey.browserUnsupported': 'This browser does not support passkeys.',

  // The consent page when the request was refused (app/consent/page.tsx).
  'stepUp.title': 'Confirm it’s you',
  'stepUp.subtitle': 'We emailed you a 6-digit security code. Enter it to continue.',
  'stepUp.field': '6-digit code',
  'stepUp.cta': 'Verify and continue',
  'stepUp.cta.loading': 'Verifying…',
  'stepUp.resend': 'Send the code again',
  'stepUp.resend.loading': 'Sending…',
  'stepUp.sent': 'Code sent. Check your email.',
  'stepUp.sendFailed': 'Could not send a code. Check the connection and try again.',
  'stepUp.enterCode': 'Enter the 6-digit code',
  'stepUp.verified': 'Confirmed',
  'stepUp.invalid': 'That code is wrong or has expired. Ask for a new one.',
  'consent.error.generic': 'The sign-in to this app could not be completed.',
  'consent.error.nothingGranted':
    'Nothing was shared with the app. You can try again, or go back to the app and start over.',
  'consent.error.retry': 'Try again',
} as const
