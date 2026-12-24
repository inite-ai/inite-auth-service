import { OperatorClientGate } from './operator-client-gate.service';
import { Module, forwardRef } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminClientsService } from './admin-clients.service';
import { ApiKeysAdminController } from './api-keys-admin.controller';
import { SettingsAdminController } from './settings-admin.controller';
import { SettingsAdminService } from './settings-admin.service';
import { OperatorPasskeyGate } from './operator-passkey-gate.service';
import { OAuthModule } from '../oauth/oauth.module';
import { AccountStateAdminController } from './account-state-admin.controller';
import { SecurityEventsAdminController } from './security-events-admin.controller';

@Module({
  imports: [forwardRef(() => OAuthModule)],
  controllers: [
    AdminController,
    AccountStateAdminController,
    ApiKeysAdminController,
    SettingsAdminController,
    SecurityEventsAdminController,
  ],
  providers: [AdminService, AdminClientsService, SettingsAdminService, OperatorPasskeyGate, OperatorClientGate],
  exports: [AdminService],
})
export class AdminModule {}
