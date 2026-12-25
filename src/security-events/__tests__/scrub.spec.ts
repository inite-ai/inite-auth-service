import { emailRef, scrubDetails, scrubText, userAgentHash } from '../scrub';

/**
 * What an event may hold. The rule (AGENTS.md, ground rule 4): no token, no
 * secret, no full e-mail address in a log line or a row.
 */
describe('nothing that authenticates, and no address, survives into an event', () => {
  it('an e-mail address becomes a hash and its domain', () => {
    const ref = emailRef('  Someone@Example.TEST ');
    expect(ref).toEqual({
      identifierHash: expect.stringMatching(/^[0-9a-f]{32}$/),
      emailDomain: 'example.test',
    });
    expect(emailRef('someone@example.test')).toEqual(ref);
    expect(JSON.stringify(ref)).not.toContain('someone');
  });

  it('what is not an address is no reference at all', () => {
    for (const value of [undefined, null, 42, '', 'no-at-sign', '@example.test', 'someone@']) {
      expect(emailRef(value)).toBeNull();
    }
  });

  it('an address inside free text is replaced where it stands', () => {
    const clean = scrubText('disabled after a report from someone@example.test today');
    expect(clean).not.toContain('someone@');
    expect(clean).toMatch(/from [0-9a-f]{16}@example\.test today/);
  });

  it('a signed token inside text is redacted', () => {
    // Assembled here so no token-shaped literal sits in the repository.
    const jwt = ['eyJ' + 'a'.repeat(16), 'b'.repeat(24), 'c'.repeat(12)].join('.');
    expect(scrubText(`presented ${jwt}`)).toBe('presented [redacted]');
  });

  it('control characters cannot start a second log line, and text is bounded', () => {
    expect(scrubText('a\r\n{"stream":"security_event"}')).toBe('a {"stream":"security_event"}');
    expect(scrubText('x'.repeat(5000))).toHaveLength(200);
  });

  it('keys that name a secret are dropped, whatever they hold', () => {
    const clean = scrubDetails({
      access_token: 'abc',
      refreshToken: 'def',
      client_secret: 's',
      password: 'p',
      code: '123456',
      otp: '654321',
      cookie: 'inite.sid=1',
      authorization: 'Bearer x',
      sessionId: 'sess',
      SAMLResponse_assertion: '<xml/>',
      grant: 'authorization_code',
    });
    expect(clean).toEqual({ grant: 'authorization_code' });
  });

  it('a count or a flag under such a name is kept: it is not a secret', () => {
    expect(scrubDetails({ refreshTokensRevoked: 3, hasPassword: true })).toEqual({
      refreshTokensRevoked: 3,
      hasPassword: true,
    });
  });

  it('an `email` key is replaced by the reference', () => {
    const clean = scrubDetails({
      email: 'someone@example.test',
      nested: { email: 'other@example.test' },
    });
    expect(JSON.stringify(clean)).not.toMatch(/someone|other/);
    expect(clean).toMatchObject({
      emailDomain: 'example.test',
      nested: { emailDomain: 'example.test' },
    });
  });

  it('nested values are scrubbed too, to a bounded depth and size', () => {
    const clean = scrubDetails({
      list: ['someone@example.test', 1, { token: 'x', kept: 'y' }],
      deep: { a: { b: { c: { d: 'too deep' } } } },
      fn: () => 1,
      many: Array.from({ length: 500 }, (_, i) => i),
    })!;
    expect(JSON.stringify(clean)).not.toContain('someone@');
    expect(clean.list).toEqual([expect.stringMatching(/@example\.test$/), 1, { kept: 'y' }]);
    expect(JSON.stringify(clean)).not.toContain('too deep');
    expect(clean).not.toHaveProperty('fn');
    expect(clean.many).toHaveLength(50);
  });

  it('nothing left is null, not an empty object', () => {
    expect(scrubDetails({ token: 'x' })).toBeNull();
    expect(scrubDetails(undefined)).toBeNull();
  });

  it('a user agent is kept as a hash only', () => {
    expect(userAgentHash('Mozilla/5.0 (X11)')).toMatch(/^[0-9a-f]{16}$/);
    expect(userAgentHash('')).toBeNull();
    expect(userAgentHash(undefined)).toBeNull();
  });
});
