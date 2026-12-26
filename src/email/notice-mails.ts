import { escapeHtml, plainLabel } from './mail-text';

/**
 * The security notices: subject and body, from values already made safe to
 * print (EmailService decides whether a name is printed at all). Every
 * interpolated value that is not a constant here is escaped.
 */
export interface Mail {
  subject: string;
  html: string;
}

const BUTTON =
  'display: inline-block; padding: 12px 24px; background: linear-gradient(135deg, #8b5cf6, #ec4899); color: white; text-decoration: none; border-radius: 8px;';

/**
 * The way out for somebody who did not ask for the mail. A link to a page
 * with one button; nothing happens until the button is pressed.
 */
export function notMeBlock(notMeUrl: string | undefined): string {
  if (!notMeUrl) return '';
  const href = escapeHtml(notMeUrl);
  return `
        <p style="font-size:13px;color:#64748b">Not you? <a href="${href}">This wasn't me</a>: we remove what was started with this address and do not write to it again.</p>`;
}

const hi = (name: string | null): string => `<p>Hi${name ? ` ${escapeHtml(name)}` : ''},</p>`;

export function passkeyChangedMail(name: string | null, change: 'added' | 'removed', frontend: string): Mail {
  const account = escapeHtml(`${frontend}/account`);
  return {
    subject: `[INITE] A passkey was ${change}`,
    html: `
        <h1>Passkey ${change === 'added' ? 'Added' : 'Removed'}</h1>
        ${hi(name)}
        <p>A passkey was just ${change === 'added' ? 'added to' : 'removed from'} your INITE account.</p>
        <p>If this was you — no action needed.</p>
        <p><strong>If this wasn't you</strong>, review the passkeys and sessions of your account at <a href="${account}">${account}</a> and change your password.</p>
      `,
  };
}

/**
 * The "if this wasn't you, reset your password" link is the recovery
 * surface: without it, somebody who guessed a password holds the account
 * silently.
 */
export function passwordChangedMail(name: string | null, frontend: string): Mail {
  const resetUrl = escapeHtml(`${frontend}/forgot-password`);
  return {
    subject: '[INITE] Your password was changed',
    html: `
        <h1>Password Changed</h1>
        ${hi(name)}
        <p>Your INITE account password was just changed.</p>
        <p>If this was you — no action needed.</p>
        <p><strong>If this wasn't you</strong>, your account may be compromised. Reset your password immediately:</p>
        <p><a href="${resetUrl}" style="${BUTTON}">Reset password</a></p>
        <p>Or open <a href="${resetUrl}">${resetUrl}</a>.</p>
      `,
  };
}

export function failedLoginThresholdMail(name: string | null, attemptCount: number, frontend: string): Mail {
  const base = escapeHtml(frontend);
  return {
    subject: '[INITE] Multiple failed sign-in attempts',
    html: `
        <h1>Failed Sign-In Attempts Detected</h1>
        ${hi(name)}
        <p>We detected <strong>${Number(attemptCount)} failed sign-in attempts</strong> to your INITE account in the last few minutes.</p>
        <p>If this was you — try the <a href="${base}/forgot-password">password reset</a> flow.</p>
        <p><strong>If this wasn't you</strong>, someone is trying to access your account. Consider:</p>
        <ul>
          <li>Changing your password to something unique</li>
          <li>Enabling 2FA in your account security settings</li>
          <li>Adding a passkey for phishing-resistant sign-in</li>
        </ul>
        <p><a href="${base}/account">Review your account security</a></p>
      `,
  };
}

export function accountLockedMail(name: string | null, lockedUntil: Date, frontend: string): Mail {
  const resetUrl = escapeHtml(`${frontend}/forgot-password`);
  return {
    subject: '[INITE] Your account has been temporarily locked',
    html: `
        <h1>Account Locked</h1>
        ${hi(name)}
        <p>Your INITE account has been temporarily locked because of too many failed sign-in attempts. The lock will lift automatically at <strong>${escapeHtml(lockedUntil.toUTCString())}</strong>.</p>
        <p>If you forgot your password, reset it now and you'll be back in:</p>
        <p><a href="${resetUrl}" style="${BUTTON}">Reset password</a></p>
        <p><strong>If you didn't try to sign in</strong>, someone else is attempting to access your account. Reset your password as a precaution.</p>
      `,
  };
}

/**
 * The client's name and the scopes are written by whoever registered the
 * client, not by this server: a name that reads as a link is replaced by a
 * neutral word, and both are escaped.
 */
export function consentGrantedMail(
  name: string | null,
  grant: { clientName: string; scopes: string[] },
  frontend: string,
): Mail {
  const client = plainLabel(grant.clientName, 'an application');
  const scopeList = grant.scopes.length
    ? `<ul>${grant.scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join('')}</ul>`
    : '<p><em>(no scopes requested)</em></p>';
  return {
    subject: `[INITE] You authorized ${client}`,
    html: `
        <h1>App Authorization Granted</h1>
        ${hi(name)}
        <p>You just authorized <strong>${escapeHtml(client)}</strong> to access your INITE account with these permissions:</p>
        ${scopeList}
        <p>You can revoke this access at any time from your <a href="${escapeHtml(frontend)}/account">account security settings</a>.</p>
        <p>If you didn't authorize this app, sign in and revoke the grant immediately, then change your password.</p>
      `,
  };
}

/** To the address being replaced: the only mailbox the owner is sure to read when the change was not theirs. */
export function emailChangeNoticeMail(newEmail: string, stage: 'requested' | 'completed', frontend: string): Mail {
  const done = stage === 'completed';
  const to = escapeHtml(newEmail);
  const account = escapeHtml(`${frontend}/account`);
  return {
    subject: done ? '[INITE] Your email address was changed' : '[INITE] An email change was requested',
    html: `
        <h1>${done ? 'Email Address Changed' : 'Email Change Requested'}</h1>
        <p>${
          done
            ? `The email address of your INITE account is now <strong>${to}</strong>. You were signed out everywhere.`
            : `A change of your INITE account's email address to <strong>${to}</strong> was requested. It takes effect once the new address confirms it.`
        }</p>
        <p>If this was you — no action needed.</p>
        <p><strong>If this wasn't you</strong>, ${
          done
            ? 'contact support now'
            : `sign in at <a href="${account}">${account}</a>, cancel the change and change your password`
        }.</p>
      `,
  };
}

export function verificationMail(link: string, notMeUrl?: string): Mail {
  const href = escapeHtml(link);
  return {
    subject: '[INITE] Verify your email',
    html: `
        <h1>Verify Your Email</h1>
        <p>Somebody entered this address to create an INITE account. If that was you, confirm it:</p>
        <p><a href="${href}" style="${BUTTON}">Verify Email</a></p>
        <p>Or copy this link: <a href="${href}">${href}</a></p>
        <p>This link will expire in 24 hours.</p>
        <p>If you didn't request this, you can safely ignore this email: without the link the address is not confirmed.</p>${notMeBlock(notMeUrl)}
      `,
  };
}

/**
 * To a person who has an account, when somebody (most often they) tried to
 * sign up with their address again. The sign-up page answers the same for a
 * new and a taken address, so this mail is how the owner learns which it was.
 */
export function alreadyRegisteredMail(frontend: string): Mail {
  const base = escapeHtml(frontend);
  return {
    subject: '[INITE] You already have an account',
    html: `
        <h1>You Already Have an Account</h1>
        <p>Somebody tried to create an INITE account with this address. It already has one, so nothing was created and nothing changed.</p>
        <p>If that was you: <a href="${base}/login">sign in</a>, or <a href="${base}/reset-password">reset your password</a> if you forgot it.</p>
        <p>If it wasn't you, no action is needed.</p>
      `,
  };
}

/** Says neither who asked nor the account's current address: the recipient is not proven to be that person. */
export function emailChangeVerificationMail(link: string, notMeUrl?: string): Mail {
  const href = escapeHtml(link);
  return {
    subject: '[INITE] Confirm your new email',
    html: `
        <h1>Confirm Email Change</h1>
        <p>A change of an INITE account's email address to this address was requested.</p>
        <p>If that was you, confirm the change:</p>
        <p><a href="${href}" style="${BUTTON}">Confirm Email Change</a></p>
        <p>Or copy this link: <a href="${href}">${href}</a></p>
        <p>The link completes the change only in a browser that is signed in to that account. Opened anywhere else, it asks you to sign in to the account first.</p>
        <p>This link will expire in 24 hours.</p>
        <p>If you didn't request this change, you can safely ignore this email: nothing changes unless the link is confirmed from that account.</p>${notMeBlock(notMeUrl)}
      `,
  };
}

export function otpMail(code: string, ttlMinutes: number, to: { name: string | null; notMeUrl?: string }): Mail {
  return {
    subject: `[INITE] Your verification code: ${code}`,
    html: `
      <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#0f172a">
        <p style="font-size:14px;color:#334155">${to.name ? `Hi ${escapeHtml(to.name)},` : 'Hi,'}</p>
        <p style="font-size:14px;color:#334155">Use this code to continue signing in to INITE:</p>
        <div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;padding:16px;margin:16px 0;background:#f1f5f9;border-radius:8px">${escapeHtml(code)}</div>
        <p style="font-size:13px;color:#64748b">This code expires in ${Number(ttlMinutes)} minutes. If you didn't request it, you can safely ignore this email — someone may have mistyped their address.</p>${notMeBlock(to.notMeUrl)}
      </div>`,
  };
}
