import { SESSION_COOKIE } from '../../common/session-cookie';
import { Request, Response } from 'express';
import * as signature from 'cookie-signature';
import { stampSession } from './session-cutoff';

/**
 * Regenerate the session, bind the user + amr, and set the signed `inite.sid`
 * cookie. Shared by every login controller that establishes a first-party
 * session (OTP, SIWE wallet, …) so the cookie/session contract lives in one
 * place (avoids duplicate-function drift between controllers).
 */
export async function establishSession(
  req: Request,
  res: Response,
  bind: { sessionSecret: string; userId: string; amr: string[]; passkeyAt?: Date },
): Promise<void> {
  const session = req.session;
  if (!session) return;
  await new Promise<void>((resolve, reject) => {
    session.regenerate((err: unknown) => {
      if (err) return reject(err);
      session.userId = bind.userId;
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
