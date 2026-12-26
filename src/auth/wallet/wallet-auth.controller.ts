import { sessionSecret } from '../../common/session-secret';
import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  Res,
  HttpCode,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { WalletAuthService } from './wallet-auth.service';
import { AuthService } from '../auth.service';
import { completeFirstFactor } from '../session/first-factor';
import { SiweChallengeDto } from './dto/siwe-challenge.dto';
import { SiweVerifyDto } from './dto/siwe-verify.dto';
import { Access } from '../../access/access.decorator';
import { SignInDoor } from '../../common/throttle/sign-in-door.decorator';
import { challengeTokenOf } from '../../common/challenge/challenge-enforce';

/**
 * Sign-In With Ethereum (EIP-4361) LOGIN endpoints — unauthenticated.
 *
 *   POST /v1/auth/wallet/siwe/challenge → issue a single-use sign-in nonce
 *   POST /v1/auth/wallet/siwe/verify    → verify signature + establish session
 *
 * Mirrors the email-OTP login flow: on success we establish the first-party
 * session and return an access token in the same shape.
 */
@ApiTags('auth')
@Controller({ path: 'auth/wallet', version: '1' })
export class WalletAuthController {
  private readonly sessionSecret: string;

  constructor(
    private readonly wallet: WalletAuthService,
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {
    this.sessionSecret = sessionSecret(this.config);
  }

  /** Runtime settings the wallet screens read: set in the admin, not at build. */
  @Access.public('wallet sign-in settings for the login page')
  @Get('config')
  @ApiOperation({ summary: 'Public wallet settings for the browser' })
  browserConfig() {
    return this.wallet.browserConfig();
  }

  @Access.public('sign-in start: a message for the wallet to sign')
  @Post('siwe/challenge')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Issue a SIWE sign-in challenge for an address' })
  async challenge(@Body() body: SiweChallengeDto) {
    return this.wallet.createSiweChallenge(body.address);
  }

  @Access.public("sign-in: the wallet's signature is the proof")
  @Post('siwe/verify')
  @SignInDoor('wallet')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Verify a SIWE signature and start a session' })
  async verify(
    @Body() body: SiweVerifyDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    // The challenge token, when the page sent one: used only if this
    // sign-in creates an account (SignupPolicyService.admitWithoutEmail).
    const { user, isNewUser } = await this.wallet.verifySiweLogin(body.message, body.signature, {
      token: challengeTokenOf(req.headers),
      route: 'POST /v1/auth/wallet/siwe/verify',
    });

    const step = await completeFirstFactor(req, res, {
      sessionSecret: this.sessionSecret,
      userId: user.id,
      amr: ['siwe'],
      door: 'wallet',
    });
    if (step.pending) {
      res.json(step.answer);
      return;
    }
    const accessToken = this.authService.generateTokenForUser(user);

    res.json({
      access_token: accessToken,
      user: {
        id: user.id,
        did: user.did,
        email: user.email,
        name: user.name,
      },
      is_new_user: isNewUser,
    });
  }
}
