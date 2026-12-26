/** Strings of the pages a mailed link opens, and of the sign-up answer. English source. */
export const enMail = {
  'mail.signup.sent.title': 'Check your mailbox',
  'mail.signup.sent.body':
    'If {email} can be registered, a link to confirm it is on its way. If the address already has an account, the mail says so. Open the link in this browser to keep the password you just chose.',
  'mail.signup.sent.nothing': 'No mail after a few minutes?',
  'mail.signup.sent.allow': 'Allow mail to this address again and resend',
  'mail.signup.sent.allowHint':
    'Use this if you once answered "this wasn\'t me" to a mail from us. It works once per address.',
  'mail.signup.sent.allowed': 'Done. If the address was held back, a new mail is on its way.',
  'mail.signup.sent.signIn': 'Go to sign in',
  'mail.verify.title': 'Confirm your email address',
  'mail.verify.body': 'Press the button to confirm that this address is yours.',
  'mail.verify.cta': 'Confirm this address',
  'mail.verify.loading': 'Confirming…',
  'mail.verify.missing': 'This link is incomplete. Open it again from the mail.',
  'mail.verify.done.title': 'Address confirmed',
  'mail.verify.done.kept': 'Your address is confirmed. Go back to the tab where you signed up and sign in there, or sign in here.',
  'mail.verify.done.setPassword':
    'Your address is confirmed. This is not the browser the account was created in, so for your safety its password was removed. Set a new one to continue.',
  'mail.verify.done.changed': 'Your email address was changed. Sign in again to continue.',
  'mail.verify.signIn': 'Sign in',
  'mail.verify.setPassword': 'Set a new password',
  'mail.verify.failed.title': 'This link did not work',
  'mail.verify.failed.body': 'It may have expired or been used already. Sign in to send a new one.',
  'mail.notMe.title': 'Not your sign-up?',
  'mail.notMe.body':
    'Somebody entered your email address at INITE. If that was not you, press the button: we remove what was started with your address and do not write to it again.',
  'mail.notMe.cta': "This wasn't me",
  'mail.notMe.loading': 'Working…',
  'mail.notMe.done.title': 'Done',
  'mail.notMe.done.body':
    'Nothing is left under your address and we will not write to it again. If you ever want an account, start a sign-up and choose "Allow mail to this address again".',
  'mail.notMe.failed.title': 'This link is no longer valid',
  'mail.notMe.failed.body': 'It was used already or has expired. You can ignore the mail: nothing happens without you.',
  'mail.notMe.missing': 'This link is incomplete. Open it again from the mail.',
  // The step that adds an address to an account created without one (app/attach-email).
  'attach.title':
    'Add your email address',
  'attach.body':
    'This account has no email address yet. Add one and confirm it to continue: it is how you get back in if you lose access to your wallet or Telegram.',
  'attach.email.label':
    'Email address',
  'attach.cta':
    'Send confirmation link',
  'attach.cta.loading':
    'Sending…',
  'attach.sent.title':
    'Check your mailbox',
  'attach.sent.body':
    'If {email} can be used, a link to confirm it is on its way. Open the link in this browser. If the address already has an account, the mail says so: sign in to that account instead.',
  'attach.sent.waiting':
    'This page continues by itself once the address is confirmed.',
  'attach.sent.again':
    'Use another address or send again',
  'attach.other.text':
    'Already have an account with an email address?',
  'attach.other.link':
    'Sign in to it instead',
  'attach.error.refused':
    'This address cannot be used. Try another one.',
  'attach.error.later':
    'Too many requests. Try again later.',
  'attach.error.failed':
    'The link could not be sent. Try again.',
  'attach.challenge.required':
    'Complete the verification below, then sign in with Telegram again.',
  'mail.verify.done.attached':
    'Your address is confirmed and added to your account.',
  'mail.verify.continue':
    'Continue',
  'mail.verify.failed.attach':
    'Open the link in the browser where you signed in with your wallet or Telegram, while you are still signed in there. It may also have expired: sign in and ask for a new one.',
  'mail.verify.signInFirst.title':
    'Sign in to finish',
  'mail.verify.signInFirst.body':
    'This link changes the email address of an account, so it works only in a browser signed in to that account. Sign in to it and you come back here to confirm. The link stays valid.',
} as const
