import { SESSION_COOKIE } from '../../common/session-cookie';
import { Request, Response } from 'express';
import * as signature from 'cookie-signature';
import { stampSession } from './session-cutoff';

/**
 * Regenerate the session, bind the user + amr, and set the signed `inite.sid`
 * cookie. Shared by every login controller that establishes a first-party
 * session (OTP, SIWE wallet, passkey, federation, SAML) so the cookie/session
 * contract lives in one place (avoids duplicate-function drift between
 * controllers).
 *
 * `regenerate` replaces `req.session` with a new object under a new id; the
 * one held before the call is the session that was just destroyed. Everything
 * is therefore written to `req.session` as it is after the call: binding the
 * old object kept the id the browser arrived with, and left `req.session`
 * empty for whatever reads it later in the request (the sign-in event).
 */
export async function establishSession(
  req: Request,
  res: Response,
  bind: { sessionSecret: string; userId: string; amr: string[]; passkeyAt?: Date },
): Promise<void> {
  if (!req.session) return;
  // The sign-up this browser started outlives the new session when it is for
  // this account, as at a password sign-in (auth.controller.ts).
  const signup = req.session.signup?.userId === bind.userId ? req.session.signup : undefined;
  await new Promise<void>((resolve, reject) => {
    req.session.regenerate((err: unknown) => {
      if (err) return reject(err);
      const session = req.session;
      session.userId = bind.userId;
      if (signup) session.signup = signup;
      stampSession(session);
      session.amr = bind.amr;
      // A passkey ceremony just completed for this account (session-authn.ts).
      if (bind.passkeyAt) {
        session.passkeyAuth = {
          userId: bind.userId,
          at: Math.floor(bind.passkeyAt.getTime() / 1000),
        };
      }
      session.save((saveErr: unknown) => {
        if (saveErr) return reject(saveErr);
        const signed = 's:' + signature.sign(session.id, bind.sessionSecret);
        res.cookie(SESSION_COOKIE, signed, {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          maxAge: 7 * 24 * 60 * 60 * 1000,
          path: '/',
        });
        resolve();
      });
    });
  });
}
