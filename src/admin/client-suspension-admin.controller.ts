import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Access } from '../access/access.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { SuperadminGuard } from '../auth/guards/superadmin.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { ClientSuspensionService } from './client-suspension.service';
import { ClientSuspensionDto } from './dto/client-suspension.dto';

/** A person: the action is recorded against a name, never against a machine. */
function operatorOf(user: AuthenticatedUser): string {
  if (user.kind !== 'user')
    throw new ForbiddenException('Suspending a client is an operator’s action');
  return user.did;
}

/**
 * The client kill switch (client-suspension.service.ts). Platform operators
 * only; the reason is required and kept with the operator's DID.
 */
@ApiTags('admin')
@Controller({ path: 'admin/oauth-clients', version: '1' })
@Access.operator('platform')
@UseGuards(AdminGuard, SuperadminGuard)
export class ClientSuspensionAdminController {
  constructor(private readonly suspensions: ClientSuspensionService) {}

  /** Refuses the client everywhere, revokes its refresh tokens and agents, and signals the relying parties. */
  @Post('suspend')
  @HttpCode(HttpStatus.OK)
  async suspend(@Body() body: ClientSuspensionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.suspensions.suspend(body.clientId, {
      actor: operatorOf(user),
      reason: body.reason,
    });
  }

  /** Lifts the suspension. Tokens and agents revoked by it stay revoked. */
  @Post('resume')
  @HttpCode(HttpStatus.OK)
  async resume(@Body() body: ClientSuspensionDto, @CurrentUser() user: AuthenticatedUser) {
    return this.suspensions.resume(body.clientId, { actor: operatorOf(user), reason: body.reason });
  }
}
