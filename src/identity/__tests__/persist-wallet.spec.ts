import { ConflictException } from '@nestjs/common';
import { IdentityService } from '../identity.service';

/** One address, one account: also when two accounts link it at the same moment. */
describe('IdentityService.persistWallet', () => {
  const row = {
    userId: 'alice',
    address: '0xabc',
    chain: 'ethereum',
    message: 'm',
    signature: 's',
  };
  let wallet: { findUnique: jest.Mock; create: jest.Mock };
  let service: IdentityService;

  beforeEach(() => {
    wallet = { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() };
    service = new IdentityService({ wallet } as never, {} as never, {} as never);
  });

  it('refuses an address another account holds', async () => {
    wallet.findUnique.mockResolvedValue({ id: 'w1', userId: 'bob' });
    await expect(service.persistWallet(row)).rejects.toThrow(ConflictException);
    expect(wallet.create).not.toHaveBeenCalled();
  });

  it('answers the same when the other account wrote it between the look and the write', async () => {
    wallet.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    );
    await expect(service.persistWallet(row)).rejects.toThrow(
      'Wallet is already linked to another identity',
    );
  });

  it('returns the row when the account already holds the address, and passes other failures on', async () => {
    wallet.findUnique.mockResolvedValueOnce({ id: 'w1', userId: 'alice' });
    await expect(service.persistWallet(row)).resolves.toEqual({ id: 'w1', userId: 'alice' });
    wallet.create.mockRejectedValue(new Error('database is down'));
    await expect(service.persistWallet(row)).rejects.toThrow('database is down');
  });
});
