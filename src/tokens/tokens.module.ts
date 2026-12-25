import { Global, Module } from '@nestjs/common';
import { TokenMintService } from './token-mint.service';

/**
 * Token minting, for every module that issues a token. Global, like the
 * JwtModule it signs with: that registration (key, algorithm, key id) stays in
 * src/app.module.ts, and TokenMintService injects the JwtService it provides.
 */
@Global()
@Module({
  providers: [TokenMintService],
  exports: [TokenMintService],
})
export class TokensModule {}
