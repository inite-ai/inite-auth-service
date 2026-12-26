import { CallHandler, ExecutionContext, HttpException } from '@nestjs/common';
import { emailLookup } from '../../common/email-identity.test-fixture';
import { from, lastValueFrom } from 'rxjs';
import { IdentityController } from '../identity.controller';
import { IdentityEmailService } from '../identity-email.service';
import { readPendingEmailChange } from '../pending-email-change';
import { requestContext } from '../../common/request-context';
import { fakeSignupPolicy } from '../../common/signup/signup-policy.test-fixture';
import { openMailBudget, spentMailBudget } from '../../common/mail-budget/mail-budget.test-fixture';
import { SignInEventsInterceptor } from '../../security-events/sign-in-events.interceptor';
import {
  captureSecurityEvents,
  type CapturedSecurityEvents,
} from '../../security-events/security-events.test-fixture';

/**
 * Asking to change to an address says nothing about that address: the
 * answer, what the account then reads about itself and the mail to its own
 * address are the same whether the address is free, another account has it
 * or no link could be mailed. Which it was is in the security event only.
 */
const NEW = 'wanted@example.org';

let events: CapturedSecurityEvents;
beforeEach(() => (events = captureSecurityEvents()));
afterEach(() => events.restore());

type Taken = { emailVerified: boolean; disabledAt: Date | null } | null;

function build(
  opts: { taken?: Taken; budget?: ReturnType<typeof openMailBudget>; limit?: jest.Mock } = {},
) {
  const row: Record<string, unknown> = { id: 'u', email: 'old@example.com', passwordHash: null };
  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id?: string; email?: string } }) =>
        where.id ? { ...row } : (opts.taken ?? null),
      ),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        Object.assign(row, data),
      ),
    },
    $queryRaw: emailLookup(() => (opts.taken ? [{ id: 'other', email: NEW }] : [])),
  };
  const mail = {
    sendEmailChangeVerification: jest.fn(async () => true),
    sendEmailChangeNotice: jest.fn(async () => true),
    sendAlreadyRegistered: jest.fn(async () => true),
  };
  const limits = {
    countChangeRequest: opts.limit ?? jest.fn(async () => undefined),
    codeIssued: jest.fn(async () => undefined),
  };
  const service = new IdentityEmailService(
    prisma as never,
    mail as never,
    { get: () => 'https://auth.example' } as never,
    {} as never,
    {} as never,
    fakeSignupPolicy(),
    opts.budget ?? openMailBudget(),
    limits as never,
  );
  const controller = new IdentityController(
    {} as never,
    {} as never,
    {} as never,
    service,
    {} as never,
    {} as never,
  );
  return { controller, row, prisma, mail, limits };
}

/** The handler behind the interceptor that records attempts, in a request of its own. */
async function ask(controller: IdentityController): Promise<{ status: number; sent: string }> {
  const context = {
    getType: () => 'http',
    getClass: () => ({ name: 'IdentityController' }),
    getHandler: () => ({ name: 'changeEmail' }),
    switchToHttp: () => ({ getRequest: () => ({ user: { userId: 'u' } }) }),
  } as unknown as ExecutionContext;
  const next: CallHandler = {
    handle: () => from(controller.changeEmail('u', { newEmail: NEW, password: '' })),
  };
  const answer = await requestContext.run({ requestId: 'r' }, () =>
    lastValueFrom(new SignInEventsInterceptor().intercept(context, next)).catch(
      (error: unknown) => error,
    ),
  );
  // The mails are not waited for by the handler.
  await new Promise((resolve) => setImmediate(resolve));
  if (answer instanceof HttpException)
    return { status: answer.getStatus(), sent: JSON.stringify(answer.getResponse()) };
  return { status: 201, sent: JSON.stringify(answer) };
}

const VERIFIED_OWNER = { emailVerified: true, disabledAt: null };
const cases: Array<[string, Parameters<typeof build>[0]]> = [
  ['another verified account has', { taken: VERIFIED_OWNER }],
  ['an unverified sign-up is waiting on', { taken: { emailVerified: false, disabledAt: null } }],
  ['a disabled account has', { taken: { emailVerified: true, disabledAt: new Date() } }],
  ['no link can be mailed to', { budget: spentMailBudget() }],
];

describe('a change to an address the account may not learn about', () => {
  it.each(cases)(
    'an address %s: the answer and what the account reads are those of a free address',
    async (_what, opts) => {
      const free = build();
      const freeAnswer = await ask(free.controller);
      const other = build(opts);
      const otherAnswer = await ask(other.controller);

      expect(otherAnswer.sent).toBe(freeAnswer.sent);
      expect(otherAnswer.status).toBe(freeAnswer.status);
      expect(freeAnswer.sent).toBe(
        JSON.stringify({
          success: true,
          message: 'If the address can be used, a verification link was sent to it',
        }),
      );

      // What GET /auth/identity/me then shows, and the mail to the account's own address.
      const pending = (row: Record<string, unknown>) => readPendingEmailChange(row)?.newEmail;
      expect(pending(other.row)).toBe(NEW);
      expect(pending(free.row)).toBe(NEW);
      expect(other.mail.sendEmailChangeNotice.mock.calls).toEqual(
        free.mail.sendEmailChangeNotice.mock.calls,
      );
      expect(free.mail.sendEmailChangeNotice).toHaveBeenCalledWith(
        'old@example.com',
        NEW,
        'requested',
      );

      // No link exists: nothing was mailed to the address and nothing completes the change.
      expect(other.mail.sendEmailChangeVerification).not.toHaveBeenCalled();
      expect(other.row.pendingEmailTokenHash).toBeNull();
      expect(other.limits.codeIssued).not.toHaveBeenCalled();
      expect(free.mail.sendEmailChangeVerification).toHaveBeenCalledTimes(1);
      expect(free.row.pendingEmailTokenHash).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/));
    },
  );

  it('the security event says which it was: a request, or a refusal for a taken address', async () => {
    await ask(build().controller);
    expect(events.records.map((r) => [r.event, r.reason])).toEqual([
      ['email.change_requested', null],
    ]);
    events.records.length = 0;

    await ask(build({ taken: VERIFIED_OWNER }).controller);
    expect(events.records).toEqual([
      expect.objectContaining({
        event: 'credential.change_refused',
        reason: 'address_taken',
        subjectUserId: 'u',
        details: expect.objectContaining({ kind: 'email' }),
      }),
    ]);
    expect(JSON.stringify(events.records)).not.toContain('example.org');
  });

  it('only a verified owner who is not disabled is told by mail, as at sign-up', async () => {
    const told = build({ taken: VERIFIED_OWNER });
    await ask(told.controller);
    expect(told.mail.sendAlreadyRegistered).toHaveBeenCalledWith(NEW);
    for (const taken of [
      { emailVerified: false, disabledAt: null },
      { emailVerified: true, disabledAt: new Date() },
    ]) {
      const quiet = build({ taken });
      await ask(quiet.controller);
      expect(quiet.mail.sendAlreadyRegistered).not.toHaveBeenCalled();
    }
  });

  it('a request replaces the link of the one before it, whatever the address', async () => {
    const { controller, row } = build({ taken: VERIFIED_OWNER });
    Object.assign(row, {
      pendingEmail: 'earlier@example.org',
      pendingEmailTokenHash: 'a'.repeat(64),
    });
    await ask(controller);
    expect(row).toMatchObject({ pendingEmail: NEW, pendingEmailTokenHash: null });
  });

  it('is counted against the daily number before the address is looked up', async () => {
    const limit = jest.fn(async () => {
      throw new HttpException('later', 429);
    });
    for (const taken of [null, VERIFIED_OWNER]) {
      const { controller, prisma, mail } = build({ taken, limit });
      await expect(ask(controller)).resolves.toMatchObject({ status: 429 });
      expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(mail.sendAlreadyRegistered).not.toHaveBeenCalled();
    }
  });

  it('does not wait for the mail server, and a failed send changes nothing', async () => {
    for (const taken of [null, VERIFIED_OWNER]) {
      const { controller, mail } = build({ taken });
      mail.sendEmailChangeVerification.mockReturnValue(new Promise<boolean>(() => undefined));
      mail.sendAlreadyRegistered.mockReturnValue(new Promise<boolean>(() => undefined));
      await expect(ask(controller)).resolves.toMatchObject({ status: 201 });
    }
    const failing = build();
    failing.mail.sendEmailChangeVerification.mockRejectedValue(new Error('smtp down'));
    await expect(ask(failing.controller)).resolves.toMatchObject({ status: 201 });
    expect(failing.mail.sendEmailChangeNotice).toHaveBeenCalledTimes(1);
  });
});
