import { MachineScope } from './machine-operator';
import { Controller, Get, Post, Put, Delete, Body, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Access } from '../access/access.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { AdminService } from './admin.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/authenticated-user';

/** Who an action is recorded as done by: the operator's DID, or a machine's subject. */
const actorOf = (user: AuthenticatedUser): string => (user.kind === 'user' ? user.did : user.sub);

/**
 * Users are platform-wide: these rows carry no tenant, so a company-scoped
 * admin has no slice of them to manage. Every route here requires a
 * superadmin (SuperadminGuard); left on AdminGuard, a scoped admin could
 * grant itself `superadmin`. OAuth clients are in
 * admin-clients.controller.ts under the same rule, and the audit log, the
 * one tenant-scoped part of the admin API, in admin-audit.controller.ts.
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin', version: '1' })
@UseGuards(AdminGuard)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  // ==================== Dashboard Stats ====================

  @Access.operator('platform', { machine: 'admin:stats:read' })
  @MachineScope('admin:stats:read')
  @Get('stats')
  @UseGuards(SuperadminGuard)
  async getStats() {
    return this.adminService.getStats();
  }

  // ==================== Users Management ====================

  @Access.operator('platform', { machine: 'admin:users:read' })
  @MachineScope('admin:users:read')
  @Get('users')
  @UseGuards(SuperadminGuard)
  async getAllUsers(@Query('page') page = '1', @Query('limit') limit = '50') {
    return this.adminService.getAllUsers(parseInt(page), parseInt(limit));
  }

  @Access.operator('platform', { machine: 'admin:users:read' })
  @MachineScope('admin:users:read')
  @Get('users/:userId')
  @UseGuards(SuperadminGuard)
  async getUserById(@Param('userId') userId: string) {
    return this.adminService.getUserById(userId);
  }

  @Put('users/:userId')
  @UseGuards(SuperadminGuard)
  async updateUser(
    @Param('userId') userId: string,
    @Body()
    body: Partial<{
      name: string;
      email: string;
      emailVerified: boolean;
      bio: string;
      location: string;
      profession: string;
      metadata: Record<string, unknown>;
    }>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.adminService.updateUser(userId, body, actorOf(user));
  }

  @Put('users/:userId/roles')
  @UseGuards(SuperadminGuard)
  async updateUserRoles(
    @Param('userId') userId: string,
    @Body() body: { roles: string[] },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.adminService.updateUserRoles(userId, body.roles, actorOf(user));
  }

  @Delete('users/:userId')
  @UseGuards(SuperadminGuard)
  async deleteUser(@Param('userId') userId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.adminService.deleteUser(userId, actorOf(user));
  }

  /**
   * Emergency session kill: revoke every refresh token for the user
   * + 24h lockout + best-effort back-channel logout fan-out. Use for
   * compromise / lost-device incident response. Active access tokens
   * live until their (short) expiry; nothing past that.
   */
  @Post('users/:userId/revoke-sessions')
  @UseGuards(SuperadminGuard)
  async revokeUserSessions(
    @Param('userId') userId: string,
    @Body() body: { reason?: string; lockoutHours?: number } = {},
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.adminService.revokeAllUserSessions(userId, {
      reason: body.reason,
      lockoutHours: body.lockoutHours,
      actor: actorOf(user),
    });
  }
}
