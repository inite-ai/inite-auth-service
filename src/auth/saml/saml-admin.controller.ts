import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../guards/admin.guard';
import { CurrentUser } from '../decorators/current-user.decorator';
import { AuthenticatedUser } from '../authenticated-user';
import { resolveAdminScope, AdminScope } from '../../admin/admin-scope';
import { SamlAdminService, SamlConnectionView } from './saml-admin.service';
import { SamlService } from './saml.service';
import { CreateSamlConnectionDto } from './dto/create-saml-connection.dto';
import { SuperadminGuard } from '../guards/superadmin.guard';
import { Access } from '../../access/access.decorator';

/**
 * Admin API to provision per-tenant SAML IdP connections, tenant-scoped like the
 * organizations admin. The IdP signing certificate is encrypted at rest and
 * never returned. Each connection is returned with the service-provider URLs
 * to register at the identity provider (`sp`), built where the sign-in
 * itself builds them, so the console cannot show a different set.
 */
@ApiTags('admin')
@Access.operator('platform')
@Controller({ path: 'admin/saml/connections', version: '1' })
@UseGuards(AdminGuard)
export class SamlAdminController {
  constructor(
    private readonly saml: SamlAdminService,
    private readonly sp: SamlService,
  ) {}

  private withSp(view: SamlConnectionView) {
    return { ...view, sp: this.sp.spUrls(view.slug) };
  }

  private scope(user: AuthenticatedUser): AdminScope {
    const scope = resolveAdminScope(user);
    if (!scope) throw new ForbiddenException('admin access required');
    return scope;
  }

  @Access.operator('tenant')
  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    return (await this.saml.list(this.scope(user))).map((view) => this.withSp(view));
  }

  /** Platform operators only: a connection carries a certificate that signs people in. */
  @Post()
  @UseGuards(SuperadminGuard)
  async create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateSamlConnectionDto) {
    return this.withSp(await this.saml.create(this.scope(user), dto));
  }

  @Delete(':id')
  @UseGuards(SuperadminGuard)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    await this.saml.remove(this.scope(user), id);
    return { success: true };
  }
}
