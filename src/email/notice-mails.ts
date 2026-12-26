import { escapeHtml, plainLabel } from './mail-text';
import type { MailTexts } from './i18n';

/**
 * The security notices: subject and body, from values already made safe to
 * print (EmailService decides whether a name is printed at all). The
 * sentences come from `t`, the texts of the recipient's language (./i18n);
 * the markup and every link target are written here, and every value that
 * is not a constant is escaped here before a sentence takes it.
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
export function notMeBlock(t: MailTexts, notMeUrl: string | undefined): string {
  if (!notMeUrl) return '';
  const href = escapeHtml(notMeUrl);
  return `
        <p style="font-size:13px;color:#64748b">${t.notMe.lead} <a href="${href}">${t.notMe.link}</a>${t.notMe.tail}</p>`;
}

const hi = (t: MailTexts, name: string | null): string => `<p>${t.hi(name ? escapeHtml(name) : null)}</p>`;

/** A link that shows its own target. */
const shown = (href: string): string => `<a href="${href}">${href}</a>`;

export function passkeyChangedMail(
  t: MailTexts,
  p: { name: string | null; change: 'added' | 'removed'; frontend: string },
): Mail {
  const account = escapeHtml(`${p.frontend}/account`);
  const added = p.change === 'added';
  return {
    subject: t.passkeyChanged.subject(added),
    html: `
        <h1>${t.passkeyChanged.title(added)}</h1>
        ${hi(t, p.name)}
        <p>${t.passkeyChanged.body(added)}</p>
        <p>${t.ifYou}</p>
        <p>${t.passkeyChanged.ifNot(shown(account))}</p>
      `,
  };
}

/**
 * The "if this wasn't you, reset your password" link is the recovery
 * surface: without it, somebody who guessed a password holds the account
 * silently.
 */
export function passwordChangedMail(t: MailTexts, p: { name: string | null; frontend: string }): Mail {
  const resetUrl = escapeHtml(`${p.frontend}/forgot-password`);
  return {
    subject: t.passwordChanged.subject,
    html: `
        <h1>${t.passwordChanged.title}</h1>
        ${hi(t, p.name)}
        <p>${t.passwordChanged.body}</p>
        <p>${t.ifYou}</p>
        <p>${t.passwordChanged.ifNot}</p>
        <p><a href="${resetUrl}" style="${BUTTON}">${t.passwordChanged.button}</a></p>
        <p>${t.passwordChanged.orOpen(shown(resetUrl))}</p>
      `,
  };
}

export function failedLoginThresholdMail(
  t: MailTexts,
  p: { name: string | null; attemptCount: number; frontend: string },
): Mail {
  const base = escapeHtml(p.frontend);
  return {
    subject: t.failedLogins.subject,
    html: `
        <h1>${t.failedLogins.title}</h1>
        ${hi(t, p.name)}
        <p>${t.failedLogins.body(Number(p.attemptCount))}</p>
        <p>${t.failedLogins.ifYou(`${base}/forgot-password`)}</p>
        <p>${t.failedLogins.ifNot}</p>
        <ul>
          ${t.failedLogins.tips.map((tip) => `<li>${tip}</li>`).join('\n          ')}
        </ul>
        <p><a href="${base}/account">${t.failedLogins.review}</a></p>
      `,
  };
}

export function accountLockedMail(
  t: MailTexts,
  p: { name: string | null; lockedUntil: Date; frontend: string },
): Mail {
  const resetUrl = escapeHtml(`${p.frontend}/forgot-password`);
  return {
    subject: t.accountLocked.subject,
    html: `
        <h1>${t.accountLocked.title}</h1>
        ${hi(t, p.name)}
        <p>${t.accountLocked.body(escapeHtml(t.dateTime(p.lockedUntil)))}</p>
        <p>${t.accountLocked.forgot}</p>
        <p><a href="${resetUrl}" style="${BUTTON}">${t.accountLocked.button}</a></p>
        <p>${t.accountLocked.ifNot}</p>
      `,
  };
}

/**
 * The client's name and the scopes are written by whoever registered the
 * client, not by this server: a name that reads as a link is replaced by a
 * neutral word, and both are escaped.
 */
export function consentGrantedMail(
  t: MailTexts,
  p: { name: string | null; clientName: string; scopes: string[]; frontend: string },
): Mail {
  const client = plainLabel(p.clientName, t.consent.anApplication);
  const scopeList = p.scopes.length
    ? `<ul>${p.scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join('')}</ul>`
    : `<p><em>${t.consent.noScopes}</em></p>`;
  return {
    subject: t.consent.subject(client),
    html: `
        <h1>${t.consent.title}</h1>
        ${hi(t, p.name)}
        <p>${t.consent.body(escapeHtml(client))}</p>
        ${scopeList}
        <p>${t.consent.revoke(`${escapeHtml(p.frontend)}/account`)}</p>
        <p>${t.consent.ifNot}</p>
      `,
  };
}

/** To the address being replaced: the only mailbox the owner is sure to read when the change was not theirs. */
export function emailChangeNoticeMail(
  t: MailTexts,
  p: { newEmail: string; stage: 'requested' | 'completed'; frontend: string },
): Mail {
  const done = p.stage === 'completed';
  const account = escapeHtml(`${p.frontend}/account`);
  return {
    subject: t.emailChangeNotice.subject(done),
    html: `
        <h1>${t.emailChangeNotice.title(done)}</h1>
        <p>${t.emailChangeNotice.body(done, escapeHtml(p.newEmail))}</p>
        <p>${t.ifYou}</p>
        <p>${t.emailChangeNotice.ifNot(done, shown(account))}</p>
      `,
  };
}

export function verificationMail(t: MailTexts, link: string, notMeUrl?: string): Mail {
  const href = escapeHtml(link);
  return {
    subject: t.verification.subject,
    html: `
        <h1>${t.verification.title}</h1>
        <p>${t.verification.lead}</p>
        <p><a href="${href}" style="${BUTTON}">${t.verification.button}</a></p>
        <p>${t.verification.copy} ${shown(href)}</p>
        <p>${t.verification.expiry}</p>
        <p>${t.verification.ignore}</p>${notMeBlock(t, notMeUrl)}
      `,
  };
}

/**
 * To a person who has an account, when somebody (most often they) tried to
 * sign up with their address again. The sign-up page answers the same for a
 * new and a taken address, so this mail is how the owner learns which it was.
 */
export function alreadyRegisteredMail(t: MailTexts, frontend: string): Mail {
  const base = escapeHtml(frontend);
  return {
    subject: t.alreadyRegistered.subject,
    html: `
        <h1>${t.alreadyRegistered.title}</h1>
        <p>${t.alreadyRegistered.lead}</p>
        <p>${t.alreadyRegistered.ifYou(`${base}/login`, `${base}/reset-password`)}</p>
        <p>${t.alreadyRegistered.ifNot}</p>
      `,
  };
}

/** Says neither who asked nor the account's current address: the recipient is not proven to be that person. */
export function emailChangeVerificationMail(t: MailTexts, link: string, notMeUrl?: string): Mail {
  const href = escapeHtml(link);
  const text = t.emailChangeVerification;
  return {
    subject: text.subject,
    html: `
        <h1>${text.title}</h1>
        <p>${text.lead}</p>
        <p>${text.confirm}</p>
        <p><a href="${href}" style="${BUTTON}">${text.button}</a></p>
        <p>${text.copy} ${shown(href)}</p>
        <p>${text.where}</p>
        <p>${text.expiry}</p>
        <p>${text.ignore}</p>${notMeBlock(t, notMeUrl)}
      `,
  };
}

export function otpMail(
  t: MailTexts,
  p: { code: string; ttlMinutes: number; name: string | null; notMeUrl?: string },
): Mail {
  return {
    subject: t.otp.subject(p.code),
    html: `
      <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#0f172a">
        <p style="font-size:14px;color:#334155">${t.hi(p.name ? escapeHtml(p.name) : null)}</p>
        <p style="font-size:14px;color:#334155">${t.otp.lead}</p>
        <div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;padding:16px;margin:16px 0;background:#f1f5f9;border-radius:8px">${escapeHtml(p.code)}</div>
        <p style="font-size:13px;color:#64748b">${t.otp.expiry(Number(p.ttlMinutes))}</p>${notMeBlock(t, p.notMeUrl)}
      </div>`,
  };
}
