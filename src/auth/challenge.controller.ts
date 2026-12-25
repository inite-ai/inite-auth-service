import { Controller, Get, Header } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Access } from '../access/access.decorator';
import {
  ChallengeService,
  type ChallengeBrowserConfig,
} from '../common/challenge/challenge.service';

/**
 * What the sign-in pages need to show the challenge: whether it is on, the
 * public site key, and which forms show it. Read at runtime, so turning the
 * challenge on or off in Admin → Settings needs no build of the pages.
 */
@ApiTags('auth')
@Controller({ path: 'auth/challenge', version: '1' })
export class ChallengeController {
  constructor(private readonly challenge: ChallengeService) {}

  @Access.public('browser configuration of the sign-in pages: a public site key, no secret')
  @Get()
  @Header('Cache-Control', 'no-store')
  config(): ChallengeBrowserConfig {
    return this.challenge.browserConfig();
  }
}
