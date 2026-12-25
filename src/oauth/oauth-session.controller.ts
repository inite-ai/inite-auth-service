import { Controller, Get, Query, Res, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response, Request } from 'express';
import { OAuthService } from './oauth.service';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { OAuthOriginsService } from './oauth-origins.service';
import { AuthService } from '../auth/auth.service';
import { LoggerService } from '../common/logger.service';
import { BackchannelLogoutService } from './backchannel-logout.service';
import { resolvePostLogoutRedirect } from './logout-redirect';
import { clearSessionCookies } from '../common/session-cookie';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthSessionController {
  private readonly logger = new LoggerService();

  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly oauthService: OAuthService,
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly origins: OAuthOriginsService,
    private readonly authService: AuthService,
    private readonly backchannelLogout: BackchannelLogoutService,
  ) {
    this.logger.setContext('OAuthSessionController');
  }

  /**
   * Logout endpoint
   */
   
  @Access.public("RP-initiated logout: ends the caller's own session")
  @Get('logout')
  async logout(
    @Query() query: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // Capture identity + session id BEFORE we destroy the session,
    // so back-channel logout has something to put in `sub`/`sid`.
    const sid: string | undefined = req.session?.id;
    const userId = req.session?.userId;
    const userDid = userId ? await this.resolveUserDid(userId) : null;

    await this.destroySession(req);
    clearSessionCookies(res);
    if (userDid) this.fanOutBackchannel(userDid, sid);

    const target = await this.resolveLogoutRedirect(query);
    return res.redirect(target ?? (this.oauthService.getFrontendUrl() || '/'));
  }

  /** Best-effort user DID lookup (never throws — logout must always proceed). */
  private async resolveUserDid(userId: string): Promise<string | null> {
    try {
      return await this.oauthService.getUserDid(userId);
    } catch (e: unknown) {
      this.logger.warn(
        `Logout: could not resolve userDid: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  /** Destroy the session (resolves even on error so logout can't hang). */
  private async destroySession(req: Request): Promise<void> {
    if (!req.session) return;
    await new Promise<void>((resolve) => {
      req.session.destroy((err) => {
        if (err) this.logger.error('Session destroy error', err.message);
        else this.logger.session('Destroyed on logout');
        resolve();
      });
    });
  }

  /**
   * Fire-and-forget back-channel logout to RPs with backchannel_logout_uri.
   * Bounded by a per-call timeout in the service so a slow RP can't delay
   * the user's redirect.
   */
  private fanOutBackchannel(userDid: string, sid: string | undefined): void {
    this.backchannelLogout
      .endRelyingPartySessions({ userDid, sid })
      .then(({ notified, revoked }) =>
        this.logger.session('Back-channel logout fan-out', {
          recipients: notified,
          refreshTokensRevoked: revoked,
          sub: userDid,
        }),
      )
      .catch((e) =>
        this.logger.warn(
          `Back-channel fan-out error: ${e?.message ?? 'unknown'}`,
        ),
      );
  }

  /**
   * The post-logout redirect, bound to the client that asks (client_id or
   * id_token_hint); null if unsafe (logout-redirect.ts).
   */
  private async resolveLogoutRedirect(query: Record<string, unknown>): Promise<string | null> {
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
    const target = await resolvePostLogoutRedirect(
      {
        postLogoutRedirectUri: str(query.post_logout_redirect_uri),
        state: str(query.state),
        clientId: str(query.client_id),
        idTokenHint: str(query.id_token_hint),
      },
      {
        findClient: (id) => this.clientRegistry.validateClient(id).catch(() => null),
        hintClientId: (t) => this.authService.idTokenHintClientId(t),
        isTrustedOrigin: (o) => this.origins.isAllowedOrigin(o),
      },
    );
    if (!target && query.post_logout_redirect_uri) {
      this.logger.warn('Logout redirect blocked', { clientId: str(query.client_id) ?? 'none' });
    }
    return target;
  }
}
