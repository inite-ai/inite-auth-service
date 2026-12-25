import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Access } from '../access/access.decorator';
import { AccessObservationsService } from '../access/access-observations.service';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import {
  ACCESS_POLICY_MODE,
  ACCESS_POLICY_MODES,
  accessPolicyMode,
  DEFAULT_ACCESS_POLICY_MODE,
} from '../common/settings/access-policy-settings';
import { SettingsService } from '../common/settings/settings.service';

/**
 * What the route declarations would have refused, for platform operators:
 * the counts name routes and clients of every tenant. The mode itself is the
 * runtime setting ACCESS_POLICY_MODE (Admin → Settings).
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/access', version: '1' })
@UseGuards(AdminGuard, SuperadminGuard)
export class AccessPolicyAdminController {
  constructor(
    private readonly observations: AccessObservationsService,
    private readonly settings: SettingsService,
  ) {}

  @Get('would-deny')
  @ApiOperation({
    summary:
      'Requests the route declarations would refuse, counted by route, kind of caller, client and reason',
  })
  async wouldDeny(@Query('days') days?: string) {
    const span = Math.min(Math.max(Number.parseInt(days ?? '7', 10) || 7, 1), 40);
    const rows = await this.observations.wouldDeny(span);
    const byRoute = new Map<string, number>();
    for (const row of rows) byRoute.set(row.route, (byRoute.get(row.route) ?? 0) + row.count);
    return {
      mode: accessPolicyMode(this.settings.raw(ACCESS_POLICY_MODE)),
      defaultMode: DEFAULT_ACCESS_POLICY_MODE,
      modes: ACCESS_POLICY_MODES,
      days: span,
      total: rows.reduce((sum, row) => sum + row.count, 0),
      routes: [...byRoute.entries()]
        .map(([route, count]) => ({ route, count }))
        .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route)),
      rows,
    };
  }
}
