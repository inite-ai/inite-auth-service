import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  GoneException,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AppOrgsGuard } from './app-orgs.guard';
import { AppOrgsService } from './app-orgs.service';
import {
  AppOrgMembersService,
  type MemberView,
  type MembershipView,
  type RoleView,
} from './app-org-members.service';
import {
  AppOrgInvitesService,
  type InviteView,
  type IssuedInvite,
} from './app-org-invites.service';
import { type AppOrgView, type AppOrgsCaller, AppOrgRefusal } from './app-orgs';
import {
  ACTOR_HEADER,
  parseActor,
  parseTransferInput,
  parseAcceptInput,
  parseInviteInput,
  parseMemberInput,
  parseOrgInput,
  parseRole,
  parseRoleInput,
  parseSub,
} from './app-orgs.input';
import { Access } from '../access/access.decorator';

type CallerRequest = Request & { appOrgsCaller: AppOrgsCaller };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXCEPTION = {
  400: BadRequestException,
  403: ForbiddenException,
  404: NotFoundException,
  409: ConflictException,
  410: GoneException,
} as const;

/** A refusal in the service's words: {error, error_description, code}, the shape the kit reads. */
export function httpOf(err: unknown): unknown {
  if (!(err instanceof AppOrgRefusal)) return err;
  return new EXCEPTION[err.status]({
    error: err.code,
    error_description: err.message,
    code: err.code,
  });
}

/** Run a handler; a refusal becomes its HTTP answer. */
async function answer<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw httpOf(err) as HttpException;
  }
}

const slugOf = (slug: string) => slug.trim().toLowerCase();
/** The caller and (rule 10) the person it writes for, from the Inite-Actor header. */
const who = (req: CallerRequest): AppOrgsCaller => ({
  ...req.appOrgsCaller,
  actor: parseActor(req.headers[ACTOR_HEADER]),
});

/**
 * App orgs (issue #350, rules in app-orgs.ts): a product keeps its tenants'
 * teams in INITE ID. Machine callers only (AppOrgsGuard). The routes with a
 * fixed first segment (members/:sub, invites/accept) come before the /:slug
 * ones; no app-org slug can be "members" or "invites" (it carries a prefix).
 */
@ApiTags('app-orgs')
@ApiBearerAuth()
@Access.machine('orgs:manage')
@Controller({ path: 'app-orgs', version: '1' })
@UseGuards(AppOrgsGuard)
@Throttle({ default: { limit: 300, ttl: 60000 } })
export class AppOrgsController {
  constructor(
    private readonly orgs: AppOrgsService,
    private readonly members: AppOrgMembersService,
    private readonly invites: AppOrgInvitesService,
  ) {}

  @Get('members/:sub')
  memberships(@Req() req: CallerRequest, @Param('sub') sub: string): Promise<MembershipView[]> {
    return answer(() => this.members.of(req.appOrgsCaller, parseSub(sub)));
  }

  @Post('invites/accept')
  @HttpCode(200)
  accept(@Req() req: CallerRequest, @Body() body: unknown): Promise<MembershipView> {
    return answer(() => this.invites.accept(req.appOrgsCaller, parseAcceptInput(body)));
  }

  @Get()
  list(@Req() req: CallerRequest): Promise<AppOrgView[]> {
    return answer(() => this.orgs.list(req.appOrgsCaller));
  }

  @Put(':slug')
  upsert(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Body() body: unknown,
  ): Promise<AppOrgView> {
    return answer(() => this.orgs.upsert(req.appOrgsCaller, slugOf(slug), parseOrgInput(body)));
  }

  @Get(':slug')
  get(@Req() req: CallerRequest, @Param('slug') slug: string): Promise<AppOrgView> {
    return answer(() => this.orgs.get(req.appOrgsCaller, slugOf(slug)));
  }

  @Get(':slug/members')
  listMembers(@Req() req: CallerRequest, @Param('slug') slug: string): Promise<MemberView[]> {
    return answer(() => this.members.list(req.appOrgsCaller, slugOf(slug)));
  }

  // eslint-disable-next-line max-params -- NestJS decorated route handler: request, two path params, body
  @Put(':slug/members/:sub')
  putMember(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Param('sub') sub: string,
    @Body() body: unknown,
  ): Promise<MemberView> {
    return answer(() =>
      this.members.put(who(req), slugOf(slug), { sub: parseSub(sub), ...parseMemberInput(body) }),
    );
  }

  @Post(':slug/members/:sub/accept')
  @HttpCode(200)
  acceptMember(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Param('sub') sub: string,
  ): Promise<MemberView> {
    return answer(() => this.members.accept(who(req), slugOf(slug), parseSub(sub)));
  }

  @Delete(':slug/members/:sub')
  @HttpCode(204)
  removeMember(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Param('sub') sub: string,
  ): Promise<void> {
    return answer(() => this.members.remove(who(req), slugOf(slug), parseSub(sub)));
  }

  @Post(':slug/transfer')
  @HttpCode(200)
  transfer(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Body() body: unknown,
  ): Promise<MemberView[]> {
    return answer(() => this.members.transfer(who(req), slugOf(slug), parseTransferInput(body)));
  }

  @Get(':slug/roles')
  roles(@Req() req: CallerRequest, @Param('slug') slug: string): Promise<RoleView[]> {
    return answer(() => this.members.roles(req.appOrgsCaller, slugOf(slug)));
  }

  // eslint-disable-next-line max-params -- NestJS decorated route handler: request, two path params, body
  @Put(':slug/roles/:role')
  putRole(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Param('role') role: string,
    @Body() body: unknown,
  ): Promise<RoleView> {
    return answer(() =>
      this.members.putRole(who(req), slugOf(slug), {
        role: parseRole(role),
        ...parseRoleInput(role, body),
      }),
    );
  }

  @Post(':slug/invites')
  invite(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Body() body: unknown,
  ): Promise<IssuedInvite> {
    return answer(() => this.invites.create(who(req), slugOf(slug), parseInviteInput(body)));
  }

  @Get(':slug/invites')
  pending(@Req() req: CallerRequest, @Param('slug') slug: string): Promise<InviteView[]> {
    return answer(() => this.invites.pending(req.appOrgsCaller, slugOf(slug)));
  }

  @Delete(':slug/invites/:id')
  @HttpCode(204)
  revoke(
    @Req() req: CallerRequest,
    @Param('slug') slug: string,
    @Param('id') id: string,
  ): Promise<void> {
    return answer(() => {
      if (!UUID.test(id)) throw new AppOrgRefusal(404, 'invite_not_found', 'No such invite');
      return this.invites.revoke(who(req), slugOf(slug), id);
    });
  }
}
