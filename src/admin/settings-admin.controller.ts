import { MachineScope } from './machine-operator';
import {
  Controller,
  Get,
  Put,
  Delete,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/authenticated-user';
import { SettingsAdminService } from './settings-admin.service';
import { UpdateSettingDto } from './dto/update-setting.dto';
import { OperatorPasskeyGate } from './operator-passkey-gate.service';
import { Access } from '../access/access.decorator';

/**
 * Admin API for operator-tunable runtime settings (feature flags, token TTLs,
 * RAR types, mTLS config). These are global — a company admin must not flip
 * server-wide security features — so the whole controller is superadmin-only.
 * A DB override shadows the env value; DELETE reverts to env. Every write is
 * audit-logged.
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/settings', version: '1' })
@UseGuards(SuperadminGuard)
export class SettingsAdminController {
  constructor(
    private readonly settings: SettingsAdminService,
    private readonly operatorPasskey: OperatorPasskeyGate,
  ) {}

  @MachineScope('admin:settings:read')
  @Access.operator('platform', { machine: 'admin:settings:read' })
  @Get()
  list() {
    return this.settings.list();
  }

  @Put(':key')
  async set(
    @Param('key') key: string,
    @Body() dto: UpdateSettingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // Requiring a passkey for operators must not lock every operator out.
    await this.operatorPasskey.beforeSet(key, dto.value, user);
    return this.settings.set(key, dto.value, actorOf(user));
  }

  @Delete(':key')
  async reset(@Param('key') key: string, @CurrentUser() user: AuthenticatedUser) {
    await this.operatorPasskey.beforeReset(key, user);
    return this.settings.reset(key, actorOf(user));
  }
}

/** A stable identifier for the acting admin, for the audit trail. */
function actorOf(user: AuthenticatedUser): string | null {
  const principal = user as { did?: string; userId?: string; sub?: string };
  return principal.did ?? principal.userId ?? principal.sub ?? null;
}
