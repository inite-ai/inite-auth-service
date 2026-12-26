/**
 * The sign-in, sign-up and reset screens: what the forms say beyond the
 * entries of ../dictionary.ts (field controls, sending again, the passkey
 * and wallet panels, the page a sign-in link opens).
 */
export const enSignin = {
  'common.language': 'Language',
  'form.password.show': 'Show password',
  'form.password.hide': 'Hide password',
  'form.name.placeholder': 'Your name',
  'validation.password.rule': 'At least 8 characters.',
  'auth.resend.code': 'Send a new code',
  'auth.resend.link': 'Send the link again',
  'auth.resend.wait': 'Send again in {seconds} s',
  'auth.resend.sent': 'Sent again. Check your email.',
  'auth.passkey.title.create': 'Create a passkey',
  'auth.passkey.subtitle.create': 'Confirm your email with a code, then save a passkey on this device',
  'auth.passkey.cta.signin': 'Sign in with a passkey',
  'auth.passkey.hint.login':
    'Your browser offers the passkeys saved for this site. No passkey on this device? Sign in with an email code, then add one in account settings.',
  'auth.passkey.code.sent':
    'We sent a 6-digit code to {email}. Enter it, then confirm the passkey on your device.',
  'auth.passkey.cta.confirm': 'Confirm and create passkey',
  'auth.passkey.cta.creating': 'Creating your passkey…',
  'auth.passkey.failed.body':
    'You are signed in, but the passkey was not created. Try again, or continue and add one later in account settings.',
  'auth.passkey.skip': 'Continue without a passkey',
  'auth.passkey.success.signin': 'Signed in',
  'auth.passkey.success.added': 'Passkey added',
  'auth.passkey.safariHint': 'On Safari and iOS, choose “This Device” to use Touch ID or Face ID.',
  'auth.wallet.title': 'Sign in with your wallet',
  'auth.wallet.subtitle':
    'Connect your Web3 wallet and sign a message. No password, no transaction, no fee.',
  'auth.wallet.cta': 'Connect wallet and sign',
  'auth.wallet.waiting': 'Waiting for the wallet…',
  'auth.wallet.which': 'Which wallet?',
  'auth.wallet.none.title': 'No Ethereum wallet found',
  'auth.wallet.none.body':
    'This browser has no Web3 wallet (such as MetaMask). Install one and reload the page, or open this page in your wallet app’s browser.',
  'auth.wallet.none.other': 'You can also go back and sign in with an email code or a passkey.',
  'auth.wallet.rejected':
    'The request was declined in the wallet, so nothing was signed. Press the button to try again.',
  'auth.wallet.failed':
    'The wallet did not finish signing in. Unlock it and try again, or sign in another way.',
  'auth.magic.land.body': 'Confirm to finish signing in with the link from your email.',
  'auth.magic.land.verifying': 'Checking the link…',
  'auth.magic.land.verifyingBody': 'This takes a moment.',
  'auth.magic.land.created': 'Account created',
  'auth.magic.land.signedIn': 'Signed in',
  'auth.magic.land.redirecting': 'Taking you to your account…',
  'auth.magic.land.passkeyHint': 'You can add a passkey for faster sign-in in your account settings.',
  'auth.magic.land.failed': 'This link did not work',
  'auth.magic.land.failedNext':
    'A sign-in link works once and for 15 minutes. Request a new one on the sign-in page.',
  'auth.magic.land.missing': 'The link is incomplete. Open it from the email again.',
  'auth.magic.land.newLink': 'Get a new link',
  'auth.reset.error.link': 'This reset link has expired or was already used. Request a new one.',
  'auth.reset.requestNew': 'Request a new link',
} as const
