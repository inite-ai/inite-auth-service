import { Controller, Get, Delete, Param, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { JwtOrSessionGuard } from '../auth/guards/jwt-or-session.guard';
import { requirePersonId } from '../auth/require-person';
import { LoggerService } from '../common/logger.service';
import { ConsentService } from './consent.service';
import { AgentsService } from './agents.service';
import { Access } from '../access/access.decorator';

@ApiTags('oauth')
@Access.session()
@Controller({ path: 'oauth', version: '1' })
export class OAuthConsentsController {
  private readonly logger = new LoggerService();

  constructor(
    private readonly consent: ConsentService,
    private readonly agents: AgentsService,
  ) {
    this.logger.setContext('OAuthConsentsController');
  }

  /** The applications the signed-in person has let in. */
  @Get('consents')
  @UseGuards(JwtOrSessionGuard)
  async listConsents(@Req() req: Request) {
    const userId = requirePersonId(req.user);
    // Each third-party application acts as an agent with its own DID and,
    // when granted, wallet limits — shown next to it in the account.
    const [apps, agents] = await Promise.all([this.consent.list(userId), this.agents.list(userId)]);
    const byClient = new Map(agents.map((a) => [a.clientId, a]));
    return apps.map((app) => {
      const agent = byClient.get(app.clientId);
      return agent
        ? { ...app, agent: { did: agent.did, walletGrant: agent.walletGrant, lastUsedAt: agent.lastUsedAt } }
        : app;
    });
  }

  /** Disconnect an application: forget the consent, revoke its refresh tokens. */
  @Delete('consents/:clientId')
  @UseGuards(JwtOrSessionGuard)
  async revokeConsent(@Req() req: Request, @Param('clientId') clientId: string) {
    const userId = requirePersonId(req.user);
    const result = await this.consent.revoke(userId, clientId);
    // The agent goes with it: retired, and resource servers told at once.
    await this.agents.revoke(userId, clientId);
    this.logger.oauth('Consent revoked', { clientId, userId, revokedTokens: result.revokedTokens });
    return result;
  }
}
