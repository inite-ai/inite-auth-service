import * as fs from 'fs';
import * as path from 'path';
import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { JwtOrSessionGuard } from '../../auth/guards/jwt-or-session.guard';
import { SuperadminGuard } from '../../auth/guards/superadmin.guard';
import { AcceptsAnyAccessToken } from '../../auth/token-use';
import { Access, declaredAccess, describeAccess } from '../access.decorator';
import {
  agrees,
  type Ctor,
  describeGuards,
  filesDeclaringAController,
  type RouteRow,
  routeTable,
  SRC,
} from './route-table';

/**
 * Every route says who may call it, and its guards agree.
 *
 * A route used to get its guard by hand and nothing recorded that anyone had
 * thought about it: the audits of December 2026 found doors behind the wrong
 * guard and doors a machine could walk through, each of them green in CI.
 * This is the ratchet against the next one. It does not replace a guard; it
 * makes the choice of a guard a statement that is checked and reviewed.
 *
 *  - A handler with no `@Access` fails, unless the baseline lists it.
 *  - A handler whose guards do not amount to its `@Access` fails, unless the
 *    baseline lists it.
 *  - The baseline (`access-policy.baseline.json`) is today's exceptions. An
 *    entry that is no longer needed fails, so it is taken out; an entry
 *    dated after the baseline was cut fails, so none is put in.
 *  - The whole table is in `access-policy.snapshot.json`. A change to who
 *    may call a route changes that file, in the same pull request, where a
 *    reviewer sees it. `UPDATE_ACCESS_SNAPSHOT=1 npm test -- access-policy`
 *    rewrites it.
 */
const SNAPSHOT = path.join(SRC, 'access/access-policy.snapshot.json');
const BASELINE = path.join(SRC, 'access/access-policy.baseline.json');
/** The day the baseline was cut. Nothing is added to it afterwards. */
const BASELINE_DATE = '2026-12-24';
/** How many exceptions there are today. Lower it as they are worked off; never raise it. */
const BASELINE_CEILING = 16;

interface BaselineEntry {
  /** `undeclared`: no @Access. `guards-differ`: the guards do not amount to it. */
  kind: 'undeclared' | 'guards-differ';
  since: string;
  reason: string;
}
type Baseline = { routes: Record<string, BaselineEntry> };
type Snapshot = Record<string, { handler: string; access: string | null; guards: string }>;

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

function accessLine(row: RouteRow): string | null {
  if (!row.declared) return null;
  const said = describeAccess(row.declared);
  return 'reason' in row.declared ? `${said}: ${row.declared.reason}` : said;
}

function snapshotOf(rows: RouteRow[]): Snapshot {
  return Object.fromEntries(
    rows.map((r) => [
      r.route,
      { handler: r.handler, access: accessLine(r), guards: describeGuards(r.guards) },
    ]),
  );
}

/** What is wrong with a row, in the baseline's words; undefined when nothing is. */
function exceptionOf(row: RouteRow): BaselineEntry['kind'] | undefined {
  if (!row.declared) return 'undeclared';
  return agrees(row) ? undefined : 'guards-differ';
}

describe('every route declares who may call it, and its guards agree', () => {
  const rows = routeTable();
  const baseline = readJson<Baseline>(BASELINE).routes;

  it('finds the routes from the controllers themselves', () => {
    // A controller in a file the walk does not open would be a route nobody checks.
    expect(filesDeclaringAController().filter((f) => !f.endsWith('.controller.ts'))).toEqual([]);
    expect(rows.length).toBeGreaterThanOrEqual(170);
    const routes = rows.map((r) => r.route);
    expect(routes.filter((r, i) => routes.indexOf(r) !== i)).toEqual([]);
    for (const known of [
      'POST /v1/oauth/token',
      'GET /v1/admin/users',
      'GET /scim/v2/Users',
      'GET /health',
    ]) {
      expect(routes).toContain(known);
    }
  });

  it('no guard is left unread: each one is either about the caller or known not to be', () => {
    const unread = rows
      .filter((r) => r.guards.kind === 'unclassified')
      .map((r) => `${r.route}: ${describeGuards(r.guards)}`);
    expect(unread).toEqual([]);
  });

  it('a route with no @Access, or with guards that say something else, is in the baseline or fails', () => {
    const offending = rows
      .map((r) => ({ r, kind: exceptionOf(r) }))
      .filter(({ r, kind }) => kind && baseline[r.route]?.kind !== kind)
      .map(({ r, kind }) =>
        kind === 'undeclared'
          ? `${r.route} (${r.handler}) declares no @Access; its guards amount to: ${describeGuards(r.guards)}`
          : `${r.route} (${r.handler}) declares "${accessLine(r)}" and its guards amount to: ${describeGuards(r.guards)}`,
      );
    expect(offending).toEqual([]);
  });

  it('the baseline only shrinks', () => {
    const byRoute = new Map(rows.map((r) => [r.route, r]));
    const stale = Object.entries(baseline)
      .filter(([route, entry]) => {
        const row = byRoute.get(route);
        return !row || exceptionOf(row) !== entry.kind;
      })
      .map(([route]) => `${route}: no longer an exception, take it out of the baseline`);
    expect(stale).toEqual([]);
    for (const [route, entry] of Object.entries(baseline)) {
      expect({ route, since: entry.since }).toEqual({ route, since: BASELINE_DATE });
      expect(entry.reason.trim()).not.toBe('');
    }
    expect(Object.keys(baseline).length).toBeLessThanOrEqual(BASELINE_CEILING);
  });

  it('the table is the one in access-policy.snapshot.json', () => {
    const now = snapshotOf(rows);
    if (process.env.UPDATE_ACCESS_SNAPSHOT === '1') {
      fs.writeFileSync(SNAPSHOT, `${JSON.stringify(now, null, 2)}\n`);
    }
    expect(now).toEqual(readJson<Snapshot>(SNAPSHOT));
  });

  it('no route is for an agent yet: the word exists, no guard stands for it', () => {
    expect(rows.filter((r) => r.declared?.kind === 'person-or-agent').map((r) => r.route)).toEqual(
      [],
    );
  });
});

// The checks above pass today. These show they can fail.
describe('the comparison of a declaration with the guards', () => {
  @Controller({ path: 'probe', version: '1' })
  @Access.person()
  class Probe {
    @Get('own')
    @UseGuards(JwtAuthGuard)
    own() {}

    @Get('forgot-the-guard')
    forgotTheGuard() {}

    @Access.public('says it is open')
    @Get('guarded-but-says-public')
    @UseGuards(JwtAuthGuard)
    guardedButSaysPublic() {}

    @Access.person({ audience: 'auth-resource' })
    @Get('wider-than-it-says')
    @UseGuards(JwtAuthGuard)
    @AcceptsAnyAccessToken()
    widerThanItSays() {}

    @Access.operator('platform')
    @Post('operator')
    @UseGuards(SuperadminGuard)
    operator() {}

    @Access.operator('platform')
    @Post('says-operator')
    @UseGuards(JwtOrSessionGuard)
    saysOperator() {}

    @Access.person({ scope: 'profile' })
    @Get('scope-nobody-checks')
    @UseGuards(JwtAuthGuard)
    scopeNobodyChecks() {}

    @Access.personOrAgent({ scope: 'profile' })
    @Get('agent')
    @UseGuards(JwtAuthGuard)
    agent() {}
  }
  class Unknown {
    canActivate(): boolean {
      return true;
    }
  }
  @Controller('undeclared')
  class Undeclared {
    @Get()
    list() {}

    @Get('odd')
    @UseGuards(Unknown)
    odd() {}
  }
  const table = routeTable([Probe as unknown as Ctor, Undeclared as unknown as Ctor]);
  const verdict = (handler: string) => {
    const row = table.find((r) => r.handler === handler)!;
    return { declared: !!row.declared, agrees: agrees(row), guards: describeGuards(row.guards) };
  };

  it('holds when they agree, on the handler or through the controller', () => {
    expect(verdict('Probe.own')).toEqual({
      declared: true,
      agrees: true,
      guards: 'person audience=auth',
    });
    expect(verdict('Probe.operator')).toEqual({
      declared: true,
      agrees: true,
      guards: 'operator platform',
    });
  });

  it('fails a handler that inherits a declaration and has no guard', () => {
    expect(verdict('Probe.forgotTheGuard')).toEqual({
      declared: true,
      agrees: false,
      guards: 'none',
    });
  });

  it('fails a declaration that is stricter, looser or other than the guards', () => {
    for (const handler of [
      'guardedButSaysPublic',
      'widerThanItSays',
      'saysOperator',
      'scopeNobodyChecks',
      'agent',
    ]) {
      expect({ handler, agrees: verdict(`Probe.${handler}`).agrees }).toEqual({
        handler,
        agrees: false,
      });
    }
    expect(verdict('Probe.widerThanItSays').guards).toBe('person audience=any');
  });

  it('sees a handler with no declaration, and a guard it has not been told about', () => {
    expect(verdict('Undeclared.list')).toEqual({ declared: false, agrees: false, guards: 'none' });
    expect(verdict('Undeclared.odd').guards).toMatch(/^unclassified: guard not known .*Unknown/);
  });
});

describe('@Access', () => {
  it('is said once per route or controller', () => {
    expect(() => {
      class Twice {
        @Access.session()
        @Access.person()
        handler() {}
      }
      return Twice;
    }).toThrow(/declared twice/);
  });

  it('wants a reason for a route no guard protects', () => {
    expect(() => Access.public('  ')).toThrow(/needs a reason/);
    expect(() => Access.clientAuth('')).toThrow(/needs a reason/);
  });

  it('on the handler wins over the controller', () => {
    @Access.operator('tenant')
    class Mixed {
      plain() {}

      @Access.operator('platform', { machine: 'admin:stats:read' })
      strict() {}
    }
    expect(describeAccess(declaredAccess(Mixed, 'plain')!)).toBe('operator tenant');
    expect(describeAccess(declaredAccess(Mixed, 'strict')!)).toBe(
      'operator platform machine=admin:stats:read',
    );
    expect(declaredAccess(class None {}, 'missing')).toBeUndefined();
  });
});
