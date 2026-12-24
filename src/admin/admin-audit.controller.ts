import { MachineScope } from './machine-operator';
import { Controller, Get, Query, Req, Res, UseGuards, ForbiddenException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Access } from '../access/access.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { resolveAdminScope, applyScopeFilter } from './admin-scope';
import { AuditLogQuery } from './dto/audit-log-query';
import { auditRowsToCsv } from './audit-csv';
import { AuthenticatedUser } from '../auth/authenticated-user';
import { AuditQueryFilters } from '../audit/contracts/audit-query-filters';

/**
 * The audit log is the one tenant-scoped part of the admin API, so it is the
 * one part open to an organisation's admin (AdminGuard), who is kept to their
 * tenant by buildScopedAuditFilters below.
 */
@ApiTags('admin')
@Access.operator('tenant', { machine: 'admin:audit:read' })
@Controller({ path: 'admin/audit-log', version: '1' })
@UseGuards(AdminGuard)
export class AdminAuditController {
  constructor(private readonly audit: OAuthAuditService) {}

  /**
   * Tenant-scoped read of the OAuth audit log.
   *
   * Superadmin sees all rows. Scoped admins (operator JWT carries
   * `metadata.companyId`) see only their tenant — even if they pass
   * a different `companyId` query param, it gets overwritten by the
   * scope, so URL tampering can't widen visibility.
   */
  @MachineScope('admin:audit:read')
  @Get()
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
  @Get('export')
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
}
