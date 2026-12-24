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
} as const
