import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { authorizationIssuer } from '../oauth/authorize-redirect';

/**
 * A 403 for a token that lacks a scope, with the challenge a client steps up
 * from (RFC 6750 §3.1; MCP authorization, "Scope Challenge Handling"):
 * `error="insufficient_scope"`, every scope this route needs in one `scope`,
 * and where this server's Protected Resource Metadata is (RFC 9728 §5.1).
 */
export function insufficientScope(
  context: ExecutionContext,
  scope: string,
  description: string,
): ForbiddenException {
  const metadata = `${authorizationIssuer().replace(/\/+$/, '')}/.well-known/oauth-protected-resource`;
  const http = context.switchToHttp() as {
    getResponse?: () => { setHeader?: (name: string, value: string) => void } | undefined;
  };
  http
    .getResponse?.()
    ?.setHeader?.(
      'WWW-Authenticate',
      `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${metadata}"`,
    );
  return new ForbiddenException({
    error: 'insufficient_scope',
    error_description: description,
    code: 'insufficient_scope',
    scope,
  });
}
