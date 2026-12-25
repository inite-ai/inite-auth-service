import { clientChange } from './client-change';
import { MachineScope } from './machine-operator';
import { OperatorClientGate } from './operator-client-gate.service';
import { Controller, Get, Post, Put, Delete, Body, Param, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Access } from '../access/access.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { AdminService } from './admin.service';
import { OAuthAuditService } from '../audit/oauth-audit.service';
import { AuthenticatedUser } from '../auth/authenticated-user';
import { adminContext } from './admin-request-context';

/**
 * OAuth clients are platform-wide: the rows carry no tenant an organisation's
 * admin could be kept to. Every route here requires a superadmin
 * (SuperadminGuard); left on AdminGuard, a scoped admin could repoint any
 * first-party client's redirect URIs, rotate its secret, or mint an
 * untenanted `admin` M2M client.
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/oauth-clients', version: '1' })
@UseGuards(AdminGuard)
export class AdminClientsController {
  constructor(
    private readonly adminService: AdminService,
    private readonly audit: OAuthAuditService,
    private readonly operatorClients: OperatorClientGate,
  ) {}

  @Access.operator('platform', { machine: 'admin:clients:read' })
  @MachineScope('admin:clients:read')
  @Get()
  @UseGuards(SuperadminGuard)
  async getAllOAuthClients() {
    return this.adminService.getAllOAuthClients();
  }

  @Access.operator('platform', { machine: 'admin:clients:read' })
  @MachineScope('admin:clients:read')
  @Get(':clientId')
  @UseGuards(SuperadminGuard)
  async getOAuthClientById(@Param('clientId') clientId: string) {
    return this.adminService.getOAuthClientById(clientId);
  }

  @Post()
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

  @Put(':clientId')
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
    const before = await this.adminService.getOAuthClientById(clientId);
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
      metadata: { changedFields: Object.keys(body), ...clientChange(before, body) },
    });
    return result;
  }

  @Post(':clientId/rotate-secret')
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

  @Delete(':clientId')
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
