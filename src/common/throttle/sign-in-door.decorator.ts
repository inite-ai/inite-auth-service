import { applyDecorators, SetMetadata, UseGuards, UseInterceptors } from '@nestjs/common';
import { SIGN_IN_DOOR, SignInDoorGuard } from './sign-in-door.guard';
import { SignInDoorInterceptor } from './sign-in-door.interceptor';
import type { SignInDoorName } from './sign-in-pressure.service';

/**
 * Marks the handler that completes a sign-in by one method. The method's
 * refusals are counted for everyone together, and while the many-addresses
 * mode is on (Admin → Settings, off by default) a method refusing many
 * addresses holds callers it has not seen sign in (sign-in-pressure.service.ts).
 */
export function SignInDoor(door: SignInDoorName): MethodDecorator {
  return applyDecorators(
    SetMetadata(SIGN_IN_DOOR, door),
    UseGuards(SignInDoorGuard),
    UseInterceptors(SignInDoorInterceptor),
  );
}
