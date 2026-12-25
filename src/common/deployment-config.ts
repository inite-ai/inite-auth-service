import type { ConfigService } from '@nestjs/config';

/**
 * The deployment settings read by code that runs outside Nest's injector:
 * pure helpers, the problem documents of the exception filter, the outbound
 * fetch guard. Everything else injects ConfigService.
 */
export type DeploymentSetting =
  | 'FRONTEND_URL'
  | 'JWT_ISSUER'
  | 'NODE_ENV'
  | 'OAUTH_RESOURCE_REGISTRY'
  | 'OIDC_ISSUER'
  | 'OUTBOUND_ALLOW_PRIVATE_HOSTS';

type Source = Pick<ConfigService, 'get'>;

let bound: Source | undefined;

/**
 * Called once when the application is built (common.module.ts), so these
 * helpers read the same validated configuration an injected ConfigService
 * does.
 */
export function bindDeploymentConfig(config: Source): void {
  bound = config;
}

/**
 * The value of a deployment setting, as text. Before the application is
 * built, and in a unit test that builds none, it is the environment variable
 * the ConfigService itself is loaded from; an unset name is undefined either
 * way.
 */
export function deploymentSetting(name: DeploymentSetting): string | undefined {
  return bound?.get<string>(name) ?? process.env[name];
}
