import { ChallengeController } from './challenge.controller';
import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { MailPreferenceController } from './mail-preference.controller';
import { MailPreferenceService } from './mail-preference.service';
import { PasskeyController } from './passkey.controller';
import { PasskeyStepUpController } from './passkey-step-up.controller';
import { AuthAccountController } from './auth-account.controller';
import { PasskeyService } from './passkey.service';
import { MagicLinkService } from './magic-link.service';
import { HibpService } from './hibp.service';
import { LoginSecurityService } from './login-security.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { IpFloodGuard } from './guards/ip-flood.guard';
import { LoginSubnetGuard } from './guards/login-subnet.guard';
import { IdentityModule } from '../identity/identity.module';
import { EmailModule } from '../email/email.module';
import { PasskeyNoticeService } from './passkey-notice.service';
import { SecondStepController } from './second-step/second-step.controller';
import { SecondStepService } from './second-step/second-step.service';

@Module({
  imports: [
    PassportModule,
    IdentityModule,
    EmailModule,
  ],
  providers: [
    AuthService,
    MailPreferenceService,
    PasskeyService,
    PasskeyNoticeService,
    MagicLinkService,
    HibpService,
    LoginSecurityService,
    JwtStrategy,
    JwtAuthGuard,
    IpFloodGuard,
    LoginSubnetGuard,
    SecondStepService,
  ],
  controllers: [AuthController, ChallengeController, MailPreferenceController, PasskeyController, PasskeyStepUpController, AuthAccountController, SecondStepController],
  exports: [AuthService, JwtAuthGuard],
})
export class AuthModule {}
