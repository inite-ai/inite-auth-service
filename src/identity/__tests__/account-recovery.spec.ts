import { readPendingEmailChange } from '../pending-email-change';
import { generateBackupCodes, countBackupCodes } from '../backup-codes';

describe('readPendingEmailChange', () => {
  const future = () => new Date(Date.now() + 60_000);
  const past = () => new Date(Date.now() - 60_000);

  it('projects a live pending change from its columns', () => {
    const result = readPendingEmailChange({ pendingEmail: 'new@example.com', pendingEmailExpires: future() });
    expect(result).toEqual({ newEmail: 'new@example.com', expiresAt: expect.any(String) });
  });

  it('never projects the token hash', () => {
    const row = { pendingEmail: 'new@example.com', pendingEmailExpires: future(), pendingEmailTokenHash: 'hash' };
    expect(JSON.stringify(readPendingEmailChange(row))).not.toContain('hash');
  });

  it('treats a lapsed change as absent', () => {
    expect(readPendingEmailChange({ pendingEmail: 'new@example.com', pendingEmailExpires: past() })).toBeNull();
  });

  it.each([
    ['no row', null],
    ['no pending address', { pendingEmail: null, pendingEmailExpires: future() }],
    ['no expiry', { pendingEmail: 'a@b.c', pendingEmailExpires: null }],
    ['an unparseable expiry', { pendingEmail: 'a@b.c', pendingEmailExpires: new Date('soon') }],
  ])('returns null for %s', (_label, row) => {
    expect(readPendingEmailChange(row)).toBeNull();
  });
});

describe('backup codes', () => {
  it('mints ten distinct uppercase-hex codes', () => {
    const codes = generateBackupCodes();

    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    codes.forEach((code) => expect(code).toMatch(/^[0-9A-F]{8}$/));
  });

  it('does not repeat a set across calls', () => {
    expect(generateBackupCodes()).not.toEqual(generateBackupCodes());
  });

  it('counts the remaining stored codes', () => {
    expect(countBackupCodes({ backupCodes: ['a', 'b', 'c'] })).toBe(3);
  });

  it.each([
    ['null metadata', null],
    ['no backupCodes key', { other: true }],
    ['a non-array value', { backupCodes: 'AAAA' }],
  ])('reports zero remaining for %s', (_label, metadata) => {
    expect(countBackupCodes(metadata)).toBe(0);
  });
});
