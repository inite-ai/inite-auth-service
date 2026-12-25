import { Logger } from '@nestjs/common';
import { MetricsService } from '../../common/metrics.service';
import {
  SecurityEventNotWritten,
  changeWithSecurityEvents,
  writeSecurityEventIn,
} from '../must-write';
import { SecurityEventsService } from '../security-events.service';
import { resetSecurityEventSinks } from '../emit';
import {
  captureSecurityEvents,
  withChangeTransaction,
  writtenEvents,
  type CapturedSecurityEvents,
} from '../security-events.test-fixture';
import type { SecurityEvent } from '../catalogue';

/**
 * The must-write class: a change and the event that records it are one
 * transaction. The security property is the second test: when the row
 * cannot be inserted, the change is not made, and nothing says it was.
 */

/** A database of one value, with transactions that roll it back when the callback throws. */
function database() {
  const state = { value: 'before' };
  const db = withChangeTransaction({
    thing: {
      update: jest.fn(async (to: string) => {
        state.value = to;
      }),
    },
  });
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => Promise<unknown>) => {
    const snapshot = state.value;
    try {
      return await run(db);
    } catch (error) {
      state.value = snapshot;
      throw error;
    }
  });
  return { db, state };
}

const changed: SecurityEvent = {
  event: 'setting.changed',
  targetType: 'setting',
  targetId: 'X',
  actor: { kind: 'operator', userId: 'did:key:op' },
};

describe('a change and its security event are one transaction', () => {
  let captured: CapturedSecurityEvents;
  beforeEach(() => {
    captured = captureSecurityEvents();
  });
  afterEach(() => captured.restore());

  it('the row is inserted through the transaction, and the line follows the commit', async () => {
    const { db, state } = database();
    const order: string[] = [];
    db.securityEvent.create.mockImplementation(async () => void order.push(`row:${captured.lines.length}`));

    const result = await changeWithSecurityEvents(
      db as never,
      async () => {
        await db.thing.update('after');
        return 7;
      },
      (made) => ({ ...changed, details: { made } }),
    );

    expect(result).toBe(7);
    expect(state.value).toBe('after');
    expect(writtenEvents(db)).toEqual([
      expect.objectContaining({ event: 'setting.changed', targetId: 'X', details: { made: 7 } }),
    ]);
    // When the row was inserted no line had been written yet.
    expect(order).toEqual(['row:0']);
    expect(captured.parsed()).toEqual([
      expect.objectContaining({ stream: 'security_event', event: 'setting.changed' }),
    ]);
  });

  it('an insert that fails rolls the change back: no change, no line, and the caller is told', async () => {
    const { db, state } = database();
    db.securityEvent.create.mockRejectedValue(new Error('permission denied for table'));

    const attempt = changeWithSecurityEvents(
      db as never,
      () => db.thing.update('after'),
      () => changed,
    );

    await expect(attempt).rejects.toBeInstanceOf(SecurityEventNotWritten);
    await expect(attempt).rejects.toMatchObject({ status: 503 });
    expect(state.value).toBe('before');
    expect(captured.lines).toHaveLength(0);
  });

  it('a change that fails writes no event, and its own error reaches the caller', async () => {
    const { db } = database();
    const failure = new Error('unique constraint');
    await expect(
      changeWithSecurityEvents(db as never, () => Promise.reject(failure), () => changed),
    ).rejects.toBe(failure);
    expect(db.securityEvent.create).not.toHaveBeenCalled();
    expect(captured.lines).toHaveLength(0);
  });

  it('a change that turned out to be none writes none', async () => {
    const { db } = database();
    await changeWithSecurityEvents(db as never, async () => false, (written) => (written ? [changed] : []));
    expect(db.securityEvent.create).not.toHaveBeenCalled();
    expect(captured.lines).toHaveLength(0);
  });

  it('what there is much of is not written this way', async () => {
    const { db } = database();
    await expect(
      writeSecurityEventIn(db as never, { event: 'token.issued', grant: 'refresh_token' }),
    ).rejects.toThrow(/not a change-class event/);
  });

  it('the row is scrubbed like any other', async () => {
    const { db } = database();
    await changeWithSecurityEvents(db as never, async () => undefined, () => ({
      ...changed,
      details: { client_secret: 'not-a-real-secret', email: 'a@example.test' },
    }));
    const [row] = writtenEvents(db);
    expect(JSON.stringify(row)).not.toMatch(/not-a-real-secret|a@example\.test/);
  });
});

describe('a failed must-write is counted apart from a lost row', () => {
  afterEach(() => {
    resetSecurityEventSinks();
    jest.restoreAllMocks();
  });

  it('by class and effect, and logged as an error', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const metrics = new MetricsService();
    new SecurityEventsService({ insert: jest.fn() } as never, metrics);
    const { db } = database();
    db.securityEvent.create.mockRejectedValue(new Error('db down\n  at x'));

    await expect(
      changeWithSecurityEvents(db as never, async () => undefined, () => changed),
    ).rejects.toBeInstanceOf(SecurityEventNotWritten);

    const { body } = await metrics.expose();
    expect(body).toContain(
      'security_event_write_failures_total{class="change",effect="change_rolled_back"} 1',
    );
    // The change did not happen, so it is not counted as an event.
    expect(body).not.toContain('security_events_total{event="setting.changed"');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[setting.changed]: db down'));
  });
});
