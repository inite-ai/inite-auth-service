import { withChangeTransaction } from '../../security-events/security-events.test-fixture';
import { HttpException } from '@nestjs/common';
import { AccountStateService } from '../account-state.service';

/**
 * The first proof of an address makes a new verified account, and that is
 * what the per-domain share counts (SignupQuotaService). proveEmail asks
 * before it changes anything, so a proof over the limit leaves the account,
 * and the link or code that carried it, as they were.
 */
describe('a first proof is counted before anything changes', () => {
  function build(user: { email: string | null; emailVerified: boolean }) {
    const prisma = withChangeTransaction({
      user: {
        findUnique: jest.fn(async () => ({ ...user, did: 'did:example:1' })),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
    });
    const quota = { admitProof: jest.fn(async () => undefined) };
    const service = new AccountStateService(prisma as never, {} as never);
    Object.assign(service, { quota });
    return { service, prisma, quota };
  }

  it.each([
    ['email-verification', 'password'],
    ['password-reset', 'password-reset'],
    ['magic-link', 'magic-link'],
    ['email-code', 'email-code'],
  ])('a proof by %s is counted under the door %s', async (method, door) => {
    const { service, quota } = build({ email: 'a@corp.example', emailVerified: false });
    await service.proveEmail('u1', { method });
    expect(quota.admitProof).toHaveBeenCalledWith({ email: 'a@corp.example', door, userId: 'u1' });
  });

  it('over the limit nothing is written: the account stays unverified', async () => {
    const { service, prisma, quota } = build({ email: 'a@corp.example', emailVerified: false });
    quota.admitProof.mockRejectedValueOnce(new HttpException('later', 429));
    await expect(service.proveEmail('u1', { method: 'email-code' })).rejects.toMatchObject({ status: 429 });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('a sign-in provider that vouches for the address is not counted', async () => {
    const { service, quota } = build({ email: 'a@corp.example', emailVerified: false });
    await service.proveEmail('u1', { method: 'federation:google' });
    expect(quota.admitProof).not.toHaveBeenCalled();
  });

  it('an account already verified, or without an address, is not counted', async () => {
    for (const user of [
      { email: 'a@corp.example', emailVerified: true },
      { email: null, emailVerified: false },
    ]) {
      const { service, quota } = build(user);
      await service.proveEmail('u1', { method: 'magic-link' });
      expect(quota.admitProof).not.toHaveBeenCalled();
    }
  });
});
