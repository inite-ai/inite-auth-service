import { BadRequestException, Injectable } from '@nestjs/common';
import { OAuthService } from './oauth.service';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { AuthorizeQuery, ResolvedAuthorizeParams } from './dto/oauth-requests';
import { ParService } from './par.service';
import { RequestObjectService } from './request-object.service';
import { checkAuthorizationRequest } from './authorization-request';
import { mergePushed, queryToParams } from './authorize-params';

/**
 * What /authorize was asked, before it looks at who is asking: the query,
 * a signed request object (RFC 9101) or a pushed request (RFC 9126) turned
 * into one set of parameters and checked against the client. The session
 * side of the endpoint is in oauth.controller.ts.
 */
@Injectable()
export class AuthorizeRequestResolver {
  // eslint-disable-next-line max-params -- NestJS DI constructor (per-parameter injection, not a call API)
  constructor(
    private readonly oauthService: OAuthService,
    private readonly clientRegistry: OAuthClientRegistryService,
    private readonly par: ParService,
    private readonly requestObject: RequestObjectService,
  ) {}

  /** Everything /authorize checks before it looks at the session. */
  async validateAuthorize(query: AuthorizeQuery) {
    const p = await this.resolveAuthorizeParams(query);

    // Order matters: validate the basics, then the client, then PKCE —
    // preserving the original error precedence.
    this.assertAuthorizeBasics(p);
    // The rest is shared with the consent endpoints (authorization-request.ts).
    const { grantedScope, laneOrg } = await checkAuthorizationRequest(
      { clientRegistry: this.clientRegistry, oauthService: this.oauthService },
      p,
    );
    return { p, grantedScope, laneOrg };
  }

  /**
   * RFC 9126: when request_uri is presented, the inbound query params are
   * ignored (other than client_id, which binds the PAR consumption) and the
   * pushed values take over. Returns the normalized, camelCase params.
   */
  private async resolveAuthorizeParams(q: AuthorizeQuery): Promise<ResolvedAuthorizeParams> {
    // JAR (RFC 9101): a signed request object's claims take precedence over
    // the query. Mutually exclusive with request_uri (PAR).
    let effective = q;
    if (q.request) {
      if (q.request_uri) {
        throw new BadRequestException('request and request_uri are mutually exclusive');
      }
      const merged = await this.requestObject.resolve({
        request: q.request,
        clientId: q.client_id,
      });
      effective = { ...q, ...merged };
    }
    const base = queryToParams(effective);
    if (!effective.request_uri) return base;
    return this.applyPushedRequest(effective.request_uri, base);
  }

  /**
   * RFC 9126: consume the pushed request and let its values take over the
   * inbound query (client_id already bound the PAR consumption).
   */
  private async applyPushedRequest(
    requestUri: string,
    base: ResolvedAuthorizeParams,
  ): Promise<ResolvedAuthorizeParams> {
    if (!base.clientId) {
      throw new BadRequestException('client_id is required with request_uri');
    }
    const pushed = await this.par.consume(requestUri, base.clientId);
    if (!pushed) {
      throw new BadRequestException('Invalid or expired request_uri');
    }
    return mergePushed(base, pushed);
  }

  private assertAuthorizeBasics(p: ResolvedAuthorizeParams): void {
    if (!p.responseType || p.responseType !== 'code') {
      throw new BadRequestException('Invalid response_type. Only "code" is supported.');
    }
    if (!p.clientId) {
      throw new BadRequestException('client_id is required');
    }
    if (!p.redirectUri) {
      throw new BadRequestException('redirect_uri is required');
    }
  }
}
