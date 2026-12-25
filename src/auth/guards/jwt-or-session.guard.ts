import { Injectable, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { createLogger } from '../../common/logger.service';
import type { AuthenticatedUser } from '../authenticated-user';
import { AuthService } from '../auth.service';
import { isDemoPersonaUser } from '../demo-boundary';
import { assertTokenAcceptedHere } from '../token-use';
import { attachPrincipal } from '../../access/principal';

const logger = createLogger('JwtOrSessionGuard');

/**
 * Guard that accepts either the browser session or Auth's own first-party
 * token. Every route behind it acts for a person (consent, codes, step-up),
 * so a machine token, and an access token issued to a client for another
 * audience, are refused (token-use.ts): `req.user.userId` is always set.
 */
@Injectable()
export class JwtOrSessionGuard extends AuthGuard('jwt') {
  constructor(private readonly authService: AuthService) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    
    logger.debug('Checking auth', {
      hasSession: !!request.session,
      sessionId: request.session?.id,
      userId: request.session?.userId,
      hasAuthHeader: !!request.headers.authorization,
    });
    
    // Check session first
    if (request.session?.userId) {
      // A session is only as good as the account behind it: one that names a
      // demo persona (or nobody) is refused, however it came to exist
      // (demo-boundary.ts). The JWT path below refuses the same in JwtStrategy.
      const user = await this.authService.validateUser(request.session.userId).catch(() => null);
      if (!user || isDemoPersonaUser(user)) {
        logger.debug('Auth failed - session of a demo persona or unknown user');
        throw new UnauthorizedException('Authentication required');
      }
      logger.verbose(`Auth via session: ${request.session.userId}`);
      request.user = { userId: request.session.userId };
      attachPrincipal(request);
      return true;
    }
    
    // Try JWT
    try {
      const result = await super.canActivate(context);
      assertTokenAcceptedHere(context, request.user as AuthenticatedUser | undefined, {
        machines: false,
      });
      logger.verbose('Auth via JWT');
      attachPrincipal(request);
      return result as boolean;
    } catch {
      logger.debug('Auth failed - no session and no valid JWT');
      throw new UnauthorizedException('Authentication required');
    }
  }
  
  override handleRequest<TUser = AuthenticatedUser>(
    err: unknown,
    user: TUser | false | null,
  ): TUser {
    if (err || !user) {
      throw err || new UnauthorizedException('Authentication required');
    }
    return user;
  }
}
