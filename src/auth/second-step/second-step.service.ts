import {
  HttpException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { ACCOUNT_STATE_SELECT, assertAccountActive } from '../../account/account-state';
import { sessionSecret } from '../../common/session-secret';
import { refusal } from '../../common/problem/refusal';
import { SecondFactorService } from '../../identity/second-factor.service';
import { emitSecurityEvent } from '../../security-events/emit';
import { reasonOfRefusal } from '../../security-events/reasons';
import { AuthService } from '../auth.service';
import { PASSKEY_AMR } from '../operator-assurance';
import { establishSession, setSessionCookie } from '../session/establish-session';
import {
  connectSecondStepGate,
  type FirstFactor,
  type SecondStepGate,
} from '../session/first-factor';
import type { PendingSecondStep } from './pending-second-step';

/** How long a first factor stays good while the second is awaited. */
export const SECOND_STEP_TTL_MS = 5 * 60 * 1000;
/** The hosted page that asks for the code. */
export const SECOND_STEP_PAGE = '/login/second-step';

const noPendingStep = () =>
  refusal(
    new UnauthorizedException('This sign-in is no longer waiting for a code. Sign in again.'),
    'unauthenticated',
    'challenge_expired',
  );

/**
 * The second step of a sign-in for an account with two-factor on.
 *
 * After the first factor nothing says the browser is signed in: the session
 * is regenerated and holds only the pending step (who passed which first
 * factor at which door, where the sign-in goes on, and until when). It is
 * that browser's alone, because it lives in its session; it is good for
 * five minutes; and completing it regenerates the session again, so it is
 * used once. The account is read again when the code arrives: one that was
 * disabled meanwhile, or whose two-factor an operator reset, is not let in
 * on the strength of what was true five minutes earlier.
 */
@Injectable()
export class SecondStepService implements SecondStepGate {
  private readonly sessionSecret: string;

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly secondFactor: SecondFactorService,
    private readonly auth: AuthService,
  ) {
    this.sessionSecret = sessionSecret(config);
    connectSecondStepGate(this);
  }

  /**
   * A passkey that verified its holder is already two factors and resists
   * phishing; every other way in owes the second step when two-factor is on.
   */
  async required(userId: string, amr: string[]): Promise<boolean> {
    if (amr.includes(PASSKEY_AMR) && amr.includes('mfa')) return false;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { twoFactorEnabled: true },
    });
    return user?.twoFactorEnabled === true;
  }

  async open(req: Request, res: Response, first: FirstFactor): Promise<string> {
    // Without a session there is nowhere to keep the step, and the account
    // is not let in without it.
    if (!req.session) throw new ServiceUnavailableException('Sign-in is unavailable right now');
    const pending: PendingSecondStep = {
      userId: first.userId,
      amr: first.amr,
      door: first.door,
      expiresAt: Date.now() + SECOND_STEP_TTL_MS,
      ...(first.passkeyAt ? { passkeyAt: first.passkeyAt.getTime() } : {}),
      ...(first.oauthParams ? { oauthParams: first.oauthParams } : {}),
      ...(first.returnTo ? { returnTo: first.returnTo } : {}),
    };
    await new Promise<void>((resolve, reject) => {
      req.session.regenerate((err: unknown) => {
        if (err) return reject(err);
        const session = req.session;
        session.secondStep = pending;
        session.save((saveErr: unknown) => {
          if (saveErr) return reject(saveErr);
          setSessionCookie(res, session.id, first.sessionSecret);
          resolve();
        });
      });
    });
    emitSecurityEvent({
      event: 'signin.challenge_issued',
      door: 'totp',
      subjectUserId: first.userId,
      details: { firstFactor: first.door, amr: first.amr },
    });
    const frontend = this.config.get<string>('FRONTEND_URL', 'http://localhost:3000');
    return new URL(SECOND_STEP_PAGE, frontend).toString();
  }

  /** The step this browser has pending, if it still stands. */
  pendingOf(req: Request): PendingSecondStep | null {
    const pending = req.session?.secondStep;
    if (!pending || typeof pending.userId !== 'string') return null;
    return pending.expiresAt > Date.now() ? pending : null;
  }

  /** Seconds left of this browser's pending step; nothing about whose it is. */
  status(req: Request): { pending: boolean; expires_in?: number } {
    const pending = this.pendingOf(req);
    if (!pending) return { pending: false };
    return { pending: true, expires_in: Math.ceil((pending.expiresAt - Date.now()) / 1000) };
  }

  /**
   * The code against the pending step. On success the session is bound, as
   * the first-factor door would have bound it, with what both steps proved.
   */
  async complete(req: Request, res: Response, code: string) {
    const pending = this.pendingOf(req);
    if (!pending) throw noPendingStep();
    try {
      const user = await this.account(pending.userId);
      const method = await this.secondFactor.verify(user.id, code);
      const amr = [...new Set([...pending.amr, method, 'mfa'])];
      const passkeyAt = pending.passkeyAt ? new Date(pending.passkeyAt) : undefined;
      const accessToken = this.auth.generateTokenForUser(
        user,
        passkeyAt ? { amr, passkeyAt } : undefined,
      );
      await establishSession(req, res, {
        sessionSecret: this.sessionSecret,
        userId: user.id,
        amr,
        passkeyAt,
      });
      emitSecurityEvent({
        event: 'signin.succeeded',
        door: pending.door,
        subjectUserId: user.id,
        actor: { kind: 'person', userId: user.id },
        details: { amr, secondFactor: method },
      });
      return {
        access_token: accessToken,
        user: { id: user.id, did: user.did, email: user.email, name: user.name },
        oauth_params: pending.oauthParams ?? null,
        return_to: pending.returnTo ?? null,
      };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500) {
        emitSecurityEvent({
          event: 'signin.refused',
          door: pending.door,
          reason: reasonOfRefusal(error),
          subjectUserId: pending.userId,
          details: { step: 'second' },
        });
        // A wrong code may be followed by a right one. Anything else about
        // the account (disabled, two-factor gone) ends the step.
        if (error.getStatus() === 401) await this.drop(req);
      }
      throw error;
    }
  }

  private async drop(req: Request): Promise<void> {
    delete req.session.secondStep;
    await new Promise<void>((resolve) => req.session.save(() => resolve()));
  }

  /**
   * The account as it is now. Disabled, or without two-factor (an operator
   * reset it, or it never had it): the step is dropped and the person signs
   * in again, which then asks for what the account has.
   */
  private async account(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        did: true,
        email: true,
        emailVerified: true,
        name: true,
        metadata: true,
        twoFactorEnabled: true,
        ...ACCOUNT_STATE_SELECT,
      },
    });
    assertAccountActive(user);
    if (!user?.twoFactorEnabled) throw noPendingStep();
    return user;
  }
}
