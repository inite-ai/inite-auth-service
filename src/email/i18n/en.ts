import type { Locale } from '../../common/locale';

/**
 * Every sentence of every mail, in English. The other languages
 * (./ru.ts, ./es.ts, ./pt.ts) have the same shape: `MailTexts` is the type
 * of this object, so a sentence missing from one of them does not compile.
 *
 * Where a sentence is a function, what it is given is already safe to print
 * where it lands: the notices (../notice-mails.ts) escape a value before
 * they pass it and get HTML back; the layouts (../email.config.ts) pass a
 * value as it is and Handlebars escapes the whole sentence. Nothing here
 * escapes, and nothing here builds a link target.
 */
export const en = {
  lang: 'en' as Locale,
  /** A date and time, in UTC, as a sentence of this language prints it. */
  dateTime: (at: Date): string => at.toUTCString(),
  hi: (name: string | null): string => (name ? `Hi ${name},` : 'Hi,'),
  ifYou: 'If this was you — no action needed.',
  footer: {
    rights: (year: number): string => `© ${year} INITE. All rights reserved.`,
    questions: 'Questions? Contact us at ',
    privacy: 'Privacy Policy',
    terms: 'Terms of Service',
    automated: 'This is an automated message, please do not reply.',
  },
  notMe: {
    lead: 'Not you?',
    link: "This wasn't me",
    tail: ': we remove what was started with this address and do not write to it again.',
  },
  welcome: {
    subject: '[INITE] Welcome — your account has been created',
    title: 'Welcome to INITE',
    greeting: (name?: string): string => (name ? `Hello ${name}!` : 'Hello!'),
    message: 'Welcome to INITE! Your decentralized identity is now ready.',
    intro: 'With INITE, you can:',
    securityTitle: 'Secure Identity',
    securityDesc: 'Your identity is protected with decentralized technology',
    ecosystemTitle: 'Ecosystem Access',
    ecosystemDesc: 'Access all INITE services with single sign-on',
    passkeyTitle: 'Passwordless Auth',
    passkeyDesc: 'Set up passkeys for secure, passwordless login',
    button: 'Get Started',
    cta: 'Start exploring the INITE ecosystem',
  },
  passwordReset: {
    subject: '[INITE] Reset your password',
    title: 'Reset Your Password',
    greeting: (name?: string): string => (name ? `Hello ${name},` : 'Hello,'),
    instructions: 'You requested to reset your password. Click the button below to create a new password:',
    button: 'Reset Password',
    expiry: 'This link will expire in 1 hour.',
    security: 'If you did not request this, please ignore this email or contact support if you have concerns.',
  },
  magicLink: {
    subject: '[INITE] Your sign-in link',
    title: 'Sign in to INITE',
    greeting: (name?: string): string => (name ? `Hello ${name},` : 'Hello,'),
    message: 'Click the button below to sign in to your INITE account:',
    button: 'Sign In',
    expiry: 'This link will expire in 15 minutes.',
    security: 'If you did not request this, please ignore this email or contact support if you have concerns.',
  },
  newDevice: {
    subject: '[INITE] Sign-in from new device',
    title: 'Sign-in from new device',
    greeting: (name?: string): string => (name ? `Hello, ${name}!` : 'Hello!'),
    description: "We detected a sign-in to your INITE account from a device or browser you haven't used before.",
    deviceLabel: 'Device:',
    unknownDevice: 'new device or browser',
    warning: "If this wasn't you, we recommend changing your password in security settings.",
  },
  otp: {
    subject: (code: string): string => `[INITE] Your verification code: ${code}`,
    lead: 'Use this code to continue signing in to INITE:',
    expiry: (minutes: number): string =>
      `This code expires in ${minutes} minutes. If you didn't request it, you can safely ignore this email — someone may have mistyped their address.`,
  },
  verification: {
    subject: '[INITE] Verify your email',
    title: 'Verify Your Email',
    lead: 'Somebody entered this address to create an INITE account. If that was you, confirm it:',
    button: 'Verify Email',
    copy: 'Or copy this link:',
    expiry: 'This link will expire in 24 hours.',
    ignore:
      "If you didn't request this, you can safely ignore this email: without the link the address is not confirmed.",
  },
  emailChangeVerification: {
    subject: '[INITE] Confirm your new email',
    title: 'Confirm Email Change',
    lead: "A change of an INITE account's email address to this address was requested.",
    confirm: 'If that was you, confirm the change:',
    button: 'Confirm Email Change',
    copy: 'Or copy this link:',
    where:
      'The link completes the change only in a browser that is signed in to that account. Opened anywhere else, it asks you to sign in to the account first.',
    expiry: 'This link will expire in 24 hours.',
    ignore:
      "If you didn't request this change, you can safely ignore this email: nothing changes unless the link is confirmed from that account.",
  },
  alreadyRegistered: {
    subject: '[INITE] You already have an account',
    title: 'You Already Have an Account',
    lead: 'Somebody tried to create an INITE account with this address. It already has one, so nothing was created and nothing changed.',
    ifYou: (login: string, reset: string): string =>
      `If that was you: <a href="${login}">sign in</a>, or <a href="${reset}">reset your password</a> if you forgot it.`,
    ifNot: "If it wasn't you, no action is needed.",
  },
  passkeyChanged: {
    subject: (added: boolean): string => `[INITE] A passkey was ${added ? 'added' : 'removed'}`,
    title: (added: boolean): string => `Passkey ${added ? 'Added' : 'Removed'}`,
    body: (added: boolean): string =>
      `A passkey was just ${added ? 'added to' : 'removed from'} your INITE account.`,
    ifNot: (account: string): string =>
      `<strong>If this wasn't you</strong>, review the passkeys and sessions of your account at ${account} and change your password.`,
  },
  passwordChanged: {
    subject: '[INITE] Your password was changed',
    title: 'Password Changed',
    body: 'Your INITE account password was just changed.',
    ifNot: "<strong>If this wasn't you</strong>, your account may be compromised. Reset your password immediately:",
    button: 'Reset password',
    orOpen: (link: string): string => `Or open ${link}.`,
  },
  failedLogins: {
    subject: '[INITE] Multiple failed sign-in attempts',
    title: 'Failed Sign-In Attempts Detected',
    body: (count: number): string =>
      `We detected <strong>${count} failed sign-in attempts</strong> to your INITE account in the last few minutes.`,
    ifYou: (reset: string): string => `If this was you — try the <a href="${reset}">password reset</a> flow.`,
    ifNot: "<strong>If this wasn't you</strong>, someone is trying to access your account. Consider:",
    tips: [
      'Changing your password to something unique',
      'Enabling 2FA in your account security settings',
      'Adding a passkey for phishing-resistant sign-in',
    ],
    review: 'Review your account security',
  },
  accountLocked: {
    subject: '[INITE] Your account has been temporarily locked',
    title: 'Account Locked',
    body: (until: string): string =>
      `Your INITE account has been temporarily locked because of too many failed sign-in attempts. The lock will lift automatically at <strong>${until}</strong>.`,
    forgot: "If you forgot your password, reset it now and you'll be back in:",
    button: 'Reset password',
    ifNot:
      "<strong>If you didn't try to sign in</strong>, someone else is attempting to access your account. Reset your password as a precaution.",
  },
  consent: {
    subject: (client: string): string => `[INITE] You authorized ${client}`,
    anApplication: 'an application',
    title: 'App Authorization Granted',
    body: (client: string): string =>
      `You just authorized <strong>${client}</strong> to access your INITE account with these permissions:`,
    noScopes: '(no scopes requested)',
    revoke: (account: string): string =>
      `You can revoke this access at any time from your <a href="${account}">account security settings</a>.`,
    ifNot: "If you didn't authorize this app, sign in and revoke the grant immediately, then change your password.",
  },
  emailChangeNotice: {
    subject: (done: boolean): string =>
      done ? '[INITE] Your email address was changed' : '[INITE] An email change was requested',
    title: (done: boolean): string => (done ? 'Email Address Changed' : 'Email Change Requested'),
    body: (done: boolean, to: string): string =>
      done
        ? `The email address of your INITE account is now <strong>${to}</strong>. You were signed out everywhere.`
        : `A change of your INITE account's email address to <strong>${to}</strong> was requested. It takes effect once the new address confirms it.`,
    ifNot: (done: boolean, account: string): string =>
      done
        ? "<strong>If this wasn't you</strong>, contact support now."
        : `<strong>If this wasn't you</strong>, sign in at ${account}, cancel the change and change your password.`,
  },
};

export type MailTexts = typeof en;
