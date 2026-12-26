import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
} from '@nestjs/common';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';
import {
  aboutAccount,
  recordTokenRefusal,
  refusalRecorded,
  tokenRefusal,
  tokenRefusalNote,
} from '../token-refusal';

/**
 * What the server knows about a refused grant rides beside the exception,
 * never in it, and becomes one event where the token endpoint reads it.
 */
describe('the note beside a refused grant', () => {
  let events: CapturedSecurityEvents;
  beforeEach(() => {
    events = captureSecurityEvents();
  });
  afterEach(() => events.restore());

  const GRANT = { grant: 'authorization_code', clientId: 'app' };
  const invalidGrant = () =>
    new BadRequestException({ error: 'invalid_grant', error_description: 'x' });

  it('changes nothing a caller can read', () => {
    const plain = invalidGrant();
    const noted = tokenRefusal(invalidGrant(), { reason: 'code_replay', userId: 'u1' });
    expect(noted.getResponse()).toEqual(plain.getResponse());
    expect(noted.getStatus()).toBe(plain.getStatus());
    expect(noted.message).toBe(plain.message);
    expect(JSON.stringify(noted)).toBe(JSON.stringify(plain));
  });

  it('is written under its reason, by the person through the client', () => {
    const e = tokenRefusal(invalidGrant(), { reason: 'code_replay', userId: 'u1' });
    expect(recordTokenRefusal(e, GRANT)).toBe('code_replay');
    expect(events.records).toEqual([
      expect.objectContaining({
        event: 'token.refused',
        outcome: 'refused',
        reason: 'code_replay',
        clientId: 'app',
        subjectUserId: 'u1',
        actorKind: 'person',
        actorUserId: 'u1',
        actorClientId: 'app',
        details: { grant: 'authorization_code' },
      }),
    ]);
  });

  it('without a note, the reason is the code of the answer, by the client alone', () => {
    expect(recordTokenRefusal(invalidGrant(), GRANT)).toBe('invalid_grant');
    expect(recordTokenRefusal(new BadRequestException('code is required'), GRANT)).toBe(
      'invalid_request',
    );
    expect(events.records.map((r) => [r.reason, r.actorKind, r.subjectUserId])).toEqual([
      ['invalid_grant', 'machine', null],
      ['invalid_request', 'machine', null],
    ]);
  });

  it('keeps what the throw site said when the account is added on the way up', async () => {
    const thrown = Promise.reject(tokenRefusal(invalidGrant(), { reason: 'account_disabled' }));
    const e = await thrown.catch(aboutAccount('u1')).catch((caught: unknown) => caught);
    expect(tokenRefusalNote(e)).toEqual({ reason: 'account_disabled', userId: 'u1' });
    // The account a throw site named is not replaced by a later one.
    expect(tokenRefusalNote(tokenRefusal(e, { userId: 'u2', reason: 'invalid_grant' }))).toEqual({
      reason: 'account_disabled',
      userId: 'u1',
    });
  });

  it('is not written a second time when the throw site wrote its own event', () => {
    expect(recordTokenRefusal(refusalRecorded(invalidGrant()), GRANT)).toBeNull();
    expect(events.records).toEqual([]);
  });

  it.each([
    ['a device asked to wait', new BadRequestException({ error: 'authorization_pending' })],
    ['a device asked to slow down', new BadRequestException({ error: 'slow_down' })],
    ['a rate limit', new HttpException('Too Many Requests', 429)],
    ['a fault of the server', new InternalServerErrorException()],
    ['an error that is no answer at all', new Error('boom')],
  ])('%s is not a refused grant', (_name, e) => {
    expect(recordTokenRefusal(e, GRANT)).toBeNull();
    expect(events.records).toEqual([]);
  });

  it('a 403 is a refusal like any other', () => {
    const e = new ForbiddenException({ error: 'access_denied' });
    expect(recordTokenRefusal(e, GRANT)).toBe('access_denied');
  });
});
