import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { clientIp } from '../../common/client-ip';
import { SubnetRateLimiter } from '../../common/signup/subnet-rate-limiter.service';

/**
 * Password sign-in attempts per network (IPv4 /24, IPv6 /64).
 *
 * The per-address throttle and IpFloodGuard both key on one address, and
 * the per-account throttle on one account: a sweep that takes a new address
 * of the same network for every few attempts stays under all three. This
 * counts the network. The limit is deliberately far above what an office or
 * a campus behind one range does (LOGIN_SUBNET_LIMIT per LOGIN_SUBNET_WINDOW,
 * Admin → Settings; 0 = off).
 */
@Injectable()
export class LoginSubnetGuard implements CanActivate {
  constructor(private readonly subnets: SubnetRateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // req.ip is set by clientIpMiddleware: never the caller's own header.
    await this.subnets.consume('login', clientIp(context.switchToHttp().getRequest()));
    return true;
  }
}
