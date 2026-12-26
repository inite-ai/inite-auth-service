import { DcrPolicyService } from './dcr-policy.service';
import { Module, forwardRef } from '@nestjs/common';
import { OAuthService } from './oauth.service';
import { CustomerLaneService } from './customer-lane.service';
import { OAuthClientRegistryService } from './oauth-client-registry.service';
import { OAuthTokenIssuerService } from './oauth-token-issuer.service';
import { PersonalWorkspaceService } from './personal-workspace.service';
import { OAuthM2mService } from './oauth-m2m.service';
import { ExchangePartyService } from './exchange-party.service';
import { OAuthOriginsService } from './oauth-origins.service';
import { OAuthController } from './oauth.controller';
import { AuthorizeRequestResolver } from './authorize-request-resolver.service';
import { OAuthRequestController } from './oauth-request.controller';
import { OAuthSessionController } from './oauth-session.controller';
import { OAuthUserinfoController } from './oauth-userinfo.controller';
import { OAuthRevocationController } from './oauth-revocation.controller';
import { OAuthIntrospectionController } from './oauth-introspection.controller';
import { OAuthRevocationsController } from './oauth-revocations.controller';
import { OAuthClientInfoController } from './oauth-client-info.controller';
import { OAuthConsentsController } from './oauth-consents.controller';
import { TokenController } from './token.controller';
import { OAuthRegisterController } from './oauth-register.controller';
import { TokenGrantService } from './token-grant.service';
import { PkceService } from './pkce.service';
import { StepUpService } from './step-up.service';
import { TokenEndpointThrottlerGuard } from './token-throttler.guard';
import { BackchannelLogoutService } from './backchannel-logout.service';
import { ParService } from './par.service';
import { AuthFreshnessService } from './auth-freshness.service';
import { DeviceFlowService } from './device-flow.service';
import { SystemClientsSeeder } from './system-clients.seeder';
import { AgentsService } from './agents.service';
import { AgentsController } from './agents.controller';
import { ConsentService } from './consent.service';
import { DcrReaperService } from './dcr-reaper.service';
import { ClientJwksService } from './client-jwks.service';
import { ClientAssertionService } from './client-assertion.service';
import { ClientAssertionJtiStore } from './client-assertion-jti.store';
import { ClientAssertionJtiReaperService } from './client-assertion-jti-reaper.service';
import { ClientAuthService } from './client-auth.service';
import { RequestObjectService } from './request-object.service';
import { AuthorizationDetailsService } from './authorization-details.service';
import { ApiKeysService } from './api-keys.service';
import { TokenIntrospectionService } from './token-introspection.service';
import { MtlsService } from './mtls.service';
import { IdentityModule } from '../identity/identity.module';
import { AuthModule } from '../auth/auth.module';
import { EmailModule } from '../email/email.module';
import { ClientIdThrottlerGuard } from './client-throttler.guard';
import { DemoGrantService } from './demo-grant.service';
import { DemoGrantBudget } from './demo-grant-budget.service';
import { DemoGrantThrottlerGuard } from './demo-grant-throttler.guard';

import { OAuthConsentController } from './oauth-consent.controller';
import { ConsentTicketService } from './consent-ticket.service';
import { OAuthDeviceApprovalController } from './oauth-device-approval.controller';
import { DeviceApprovalTicketService } from './device-approval-ticket.service';
import { DeviceRequestGuard } from './device-request-guard.service';
@Module({
  imports: [IdentityModule, EmailModule, forwardRef(() => AuthModule)],
  providers: [
    OAuthService,
    AuthorizeRequestResolver,
    ConsentTicketService,
    DeviceApprovalTicketService,
    DeviceRequestGuard,
    CustomerLaneService,
    OAuthClientRegistryService,
    DcrPolicyService,
    OAuthTokenIssuerService,
    PersonalWorkspaceService,
    OAuthM2mService,
    ExchangePartyService,
    OAuthOriginsService,
    TokenGrantService,
    PkceService,
    StepUpService,
    TokenEndpointThrottlerGuard,
    ClientIdThrottlerGuard,
    DemoGrantThrottlerGuard,
    DemoGrantService,
    DemoGrantBudget,
    BackchannelLogoutService,
    ParService,
    AuthFreshnessService,
    DeviceFlowService,
    SystemClientsSeeder,
    ConsentService,
    AgentsService,
    DcrReaperService,
    ClientJwksService,
    ClientAssertionService,
    ClientAssertionJtiStore,
    ClientAssertionJtiReaperService,
    ClientAuthService,
    RequestObjectService,
    AuthorizationDetailsService,
    ApiKeysService,
    TokenIntrospectionService,
    MtlsService,
  ],
  controllers: [
    AgentsController,
    OAuthController,
    OAuthRequestController,
    OAuthUserinfoController,
    OAuthRevocationController,
    OAuthIntrospectionController,
    OAuthRevocationsController,
    OAuthSessionController,
    OAuthClientInfoController,
    OAuthConsentsController,
    OAuthConsentController,
    OAuthDeviceApprovalController,
    TokenController,
    OAuthRegisterController,
  ],
  exports: [
    OAuthService,
    OAuthClientRegistryService,
    ConsentService,
    OAuthOriginsService,
    StepUpService,
    BackchannelLogoutService,
    ParService,
    DeviceFlowService,
    AuthorizationDetailsService,
    ApiKeysService,
  ],
})
export class OAuthModule {}
