import { OperatorClientGate } from './operator-client-gate.service';
import { Module, forwardRef } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminAuditController } from './admin-audit.controller';
import { AdminClientsController } from './admin-clients.controller';
import { AdminService } from './admin.service';
import { AdminClientsService } from './admin-clients.service';
import { ApiKeysAdminController } from './api-keys-admin.controller';
import { SettingsAdminController } from './settings-admin.controller';
import { SignupListAdminController } from './signup-list-admin.controller';
import { SettingsAdminService } from './settings-admin.service';
import { OperatorPasskeyGate } from './operator-passkey-gate.service';
import { OAuthModule } from '../oauth/oauth.module';
import { AccountStateAdminController } from './account-state-admin.controller';
import { AccessPolicyAdminController } from './access-policy-admin.controller';
import { SecurityEventsAdminController } from './security-events-admin.controller';
import { SecurityBurstsAdminController } from './security-bursts-admin.controller';
import { ClientSuspensionAdminController } from './client-suspension-admin.controller';
import { ClientSuspensionService } from './client-suspension.service';

@Module({
  imports: [forwardRef(() => OAuthModule)],
  controllers: [
    AdminController,
    AdminClientsController,
    AdminAuditController,
    AccountStateAdminController,
    ClientSuspensionAdminController,
    ApiKeysAdminController,
    SettingsAdminController,
    SignupListAdminController,
    SecurityEventsAdminController,
    AccessPolicyAdminController,
    SecurityBurstsAdminController,
  ],
  providers: [
    AdminService,
    AdminClientsService,
    ClientSuspensionService,
    SettingsAdminService,
    OperatorPasskeyGate,
    OperatorClientGate,
  ],
  exports: [AdminService],
})
export class AdminModule {}
