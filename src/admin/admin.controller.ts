import { MachineScope } from './machine-operator';
import { OperatorClientGate } from './operator-client-gate.service';
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { AdminService } from './admin.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { resolveAdminScope, applyScopeFilter } from './admin-scope';
import { AuditLogQuery } from './dto/audit-log-query';
import { auditRowsToCsv } from './audit-csv';
import { AuthenticatedUser } from '../auth/authenticated-user';
import { AuditQueryFilters } from '../audit/contracts/audit-query-filters';

/** Pulls IP + UA off an admin request for audit-log enrichment. */
function adminContext(req: Request): {
  ip: string;
  userAgent: string;
  operatorSub: string | null;
} {
  const ip = req.ip || '';
  const user = (req as Request & { user?: AuthenticatedUser }).user;
  const operatorSub =
    user?.kind === 'user'
      ? user.userId
      : user?.kind === 'machine'
        ? user.sub
        : null;
  return {
    ip,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? '',
    operatorSub,
  };
}

/**
 * Users and OAuth clients are platform-wide: these rows carry no tenant, so a
 * company-scoped admin has no slice of them to manage. Those routes require
 * a superadmin (SuperadminGuard); left on AdminGuard, a scoped admin could
 * grant itself `superadmin`, repoint any first-party client's redirect URIs,
 * rotate its secret, or mint an untenanted `admin` M2M client. Only the audit
 * log is tenant-scoped, so only it stays open to scoped admins.
 */
@ApiTags('admin')
@Controller({ path: 'admin', version: '1' })
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly audit: OAuthAuditService,
    private readonly operatorClients: OperatorClientGate,
  ) {}

  // ==================== Dashboard Stats ====================

  @MachineScope('admin:stats:read')
  @Get('stats')
  @UseGuards(SuperadminGuard)
  async getStats() {
    return this.adminService.getStats();
  }

  // ==================== Users Management ====================

  @MachineScope('admin:users:read')
  @Get('users')
  @UseGuards(SuperadminGuard)
  async getAllUsers(@Query('page') page = '1', @Query('limit') limit = '50') {
    return this.adminService.getAllUsers(parseInt(page), parseInt(limit));
  }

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
  ) {
    return this.adminService.updateUser(userId, body);
  }

  @Put('users/:userId/roles')
  @UseGuards(SuperadminGuard)
  async updateUserRoles(
    @Param('userId') userId: string,
    @Body() body: { roles: string[] },
  ) {
    return this.adminService.updateUserRoles(userId, body.roles);
  }

  @Delete('users/:userId')
  @UseGuards(SuperadminGuard)
  async deleteUser(@Param('userId') userId: string) {
    return this.adminService.deleteUser(userId);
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
  ) {
    return this.adminService.revokeAllUserSessions(userId, body);
  }

  // ==================== OAuth Clients Management ====================

  @MachineScope('admin:clients:read')
  @Get('oauth-clients')
  @UseGuards(SuperadminGuard)
  async getAllOAuthClients() {
    return this.adminService.getAllOAuthClients();
  }

  @MachineScope('admin:clients:read')
  @Get('oauth-clients/:clientId')
  @UseGuards(SuperadminGuard)
  async getOAuthClientById(@Param('clientId') clientId: string) {
    return this.adminService.getOAuthClientById(clientId);
  }

  @Post('oauth-clients')
  @UseGuards(SuperadminGuard)
  async createOAuthClient(
    @Body()
    body: {
      name: string;
      clientId: string;
      clientSecret: string;
      redirectUris: string[];
      allowedScopes?: string[];
      allowedGrants?: string[];
      companyId?: string | null;
      allowedAudiences?: string[];
      customClaims?: unknown;
      /** One of the deployment's own apps: no consent screen. Default true. */
      firstParty?: boolean;
      /** Operator power marks (oauth/operator-client.ts). Default false. */
      machineOperator?: boolean;
      operatorClaims?: boolean;
      tokenEndpointAuthMethod?: string;
      jwks?: unknown;
      jwksUri?: string | null;
    },
    @Req() req: Request,
  ) {
    await this.operatorClients.beforeWrite(body.clientId, body, req.user as AuthenticatedUser);
    const result = await this.adminService.createOAuthClient(body);
    const ctx = adminContext(req);
    await this.audit.record({
      event: 'client.created',
      clientId: body.clientId,
      sub: ctx.operatorSub,
      scopes: body.allowedScopes ?? [],
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      success: true,
      metadata: {
        grants: body.allowedGrants,
        audiences: body.allowedAudiences,
        companyId: body.companyId,
      },
    });
    return result;
  }

  @Put('oauth-clients/:clientId')
  @UseGuards(SuperadminGuard)
  async updateOAuthClient(
    @Param('clientId') clientId: string,
    @Body()
    body: Partial<{
      name: string;
      redirectUris: string[];
      allowedScopes: string[];
      allowedGrants: string[];
      companyId: string | null;
      allowedAudiences: string[];
      active: boolean;
      logoUrl: string;
      privacyPolicyUrl: string;
      termsOfServiceUrl: string;
      customClaims: unknown;
      firstParty: boolean;
      machineOperator: boolean;
      operatorClaims: boolean;
      tokenEndpointAuthMethod: string;
      jwks: unknown;
      jwksUri: string | null;
    }>,
    @Req() req: Request,
  ) {
    await this.operatorClients.beforeWrite(clientId, body, req.user as AuthenticatedUser);
    const result = await this.adminService.updateOAuthClient(clientId, body);
    const ctx = adminContext(req);
    await this.audit.record({
      event:
        body.active === false ? 'client.deactivated' : 'client.updated',
      clientId,
      sub: ctx.operatorSub,
      scopes: body.allowedScopes,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      success: result !== null,
      metadata: { changedFields: Object.keys(body) },
    });
    return result;
  }

  @Post('oauth-clients/:clientId/rotate-secret')
  @UseGuards(SuperadminGuard)
  async rotateClientSecret(
    @Param('clientId') clientId: string,
    @Body() body: { graceWindowSeconds?: number; force?: boolean } = {},
    @Req() req: Request,
  ) {
    const result = await this.adminService.rotateClientSecret(clientId, {
      graceWindowSeconds: body.graceWindowSeconds,
      force: body.force,
    });
    const ctx = adminContext(req);
    await this.audit.record({
      event: 'client.secret_rotated',
      clientId,
      sub: ctx.operatorSub,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      success: result !== null,
      metadata: {
        force: !!body.force,
        graceWindowSeconds: result?.graceWindowSeconds ?? null,
      },
    });
    return result;
  }

  // ==================== Audit log ====================

  /**
   * Tenant-scoped read of the OAuth audit log.
   *
   * Superadmin sees all rows. Scoped admins (operator JWT carries
   * `metadata.companyId`) see only their tenant — even if they pass
   * a different `companyId` query param, it gets overwritten by the
   * scope, so URL tampering can't widen visibility.
   */
  @MachineScope('admin:audit:read')
  @Get('audit-log')
  async getAuditLog(@Query() q: AuditLogQuery, @Req() req: Request) {
    return this.audit.list(this.buildScopedAuditFilters(q, req));
  }

  /**
   * Bulk export of the (tenant-scoped) audit log as CSV or JSON for download.
   * Same scoping as getAuditLog — a scoped admin can't widen visibility via
   * ?companyId. `?format=csv` streams CSV; anything else returns JSON. The
   * X-Export-Truncated header / `truncated` flag signals the row cap was hit.
   */
  @MachineScope('admin:audit:read')
  @Get('audit-log/export')
  async exportAuditLog(
    @Query() q: AuditLogQuery,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const filters = this.buildScopedAuditFilters(q, req);
    const { rows, truncated } = await this.audit.exportRows(filters);
    const typedRows = rows as Array<Record<string, unknown>>;

    if ((q.format ?? 'json').toLowerCase() === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"');
      if (truncated) res.setHeader('X-Export-Truncated', 'true');
      res.send(auditRowsToCsv(typedRows));
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audit-log.json"');
    res.json({ rows: typedRows, count: typedRows.length, truncated });
  }

  /**
   * Resolve the operator's admin scope and translate query params into audit
   * filters. companyId is overwritten by applyScopeFilter for scoped admins —
   * a scoped admin cannot read another tenant's log by passing ?companyId=X.
   */
  private buildScopedAuditFilters(q: AuditLogQuery, req: Request) {
    const scope = resolveAdminScope(
      (req as Request & { user?: AuthenticatedUser }).user,
    );
    if (!scope) throw new ForbiddenException('Admin access required');

    // Intersect with an index signature so the mutating applyScopeFilter
    // (typed Record<string, unknown>) accepts it while list() still sees the
    // AuditQueryFilters contract.
    const filters: AuditQueryFilters & Record<string, unknown> = {
      clientId: q.clientId,
      event: q.event,
      success: q.success === undefined ? undefined : q.success === 'true',
      since: q.since ? new Date(q.since) : undefined,
      until: q.until ? new Date(q.until) : undefined,
      page: parseInt(q.page ?? '1', 10),
      limit: parseInt(q.limit ?? '50', 10),
      // The service whitelists the column, so an unknown sortBy is safely
      // ignored (falls back to newest-first) — no validation needed here.
      sortBy: q.sortBy as AuditQueryFilters['sortBy'],
      sortDir: q.sortDir === 'asc' ? 'asc' : q.sortDir === 'desc' ? 'desc' : undefined,
    };
    if (scope.kind === 'superadmin' && q.companyId) {
      filters.companyId = q.companyId;
    }
    applyScopeFilter(scope, filters);
    return filters;
  }

  @Delete('oauth-clients/:clientId')
  @UseGuards(SuperadminGuard)
  async deleteOAuthClient(
    @Param('clientId') clientId: string,
    @Req() req: Request,
  ) {
    const result = await this.adminService.deleteOAuthClient(clientId);
    const ctx = adminContext(req);
    await this.audit.record({
      event: 'client.deleted',
      clientId,
      sub: ctx.operatorSub,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      success: true,
    });
    return result;
  }
}

