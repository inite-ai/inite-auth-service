import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Every write in `src/` that can leave a membership other than `active`
 * revokes the person's API keys in that organisation (membership-end.ts).
 * This reads the source: a new delete of a membership, or a new write of a
 * status that is not the literal `'active'`, fails here until it goes
 * through the helper and is entered below.
 */
const SRC = join(__dirname, '..', '..');
const HELPER = /\b(endMembership|revokeMemberKeysIn|revokeMemberKeys)\(/;
const WRITE = /\bmembership\s*\.\s*(delete|deleteMany|update|updateMany|upsert)\s*\(/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.(spec|fixture|test-fixture)\.ts$/.test(name) ? [path] : [];
  });
}

/** The argument list of the call that opens at `from`, to its closing bracket. */
function callText(source: string, from: number): string {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    if (source[i] === '(') depth++;
    if (source[i] === ')' && --depth === 0) return source.slice(from, i + 1);
  }
  throw new Error('a call that does not close');
}

/**
 * What a write can do to the membership's place: `ends` it (a delete, or a
 * status the source does not spell `'active'`), or `keeps` it (no status
 * written, or only the literal `'active'`).
 */
function effect(method: string, call: string): 'ends' | 'keeps' {
  if (method.startsWith('delete')) return 'ends';
  // `status: true` is a select of the column, not a value written to it.
  const written = (call.match(/\bstatus\b\s*(:\s*[^,}\n]+)?/g) ?? []).filter(
    (s) => !/:\s*true\s*$/.test(s),
  );
  return written.every((s) => /:\s*'active'\s*$/.test(s)) ? 'keeps' : 'ends';
}

interface Site {
  file: string;
  method: string;
  inTransaction: boolean;
}

function endingWrites(): { sites: Site[]; helperIn: Set<string> } {
  const sites: Site[] = [];
  const helperIn = new Set<string>();
  for (const path of sources(SRC)) {
    const source = readFileSync(path, 'utf8');
    const file = relative(SRC, path);
    if (HELPER.test(source)) helperIn.add(file);
    for (const m of source.matchAll(WRITE)) {
      const open = m.index + m[0].length - 1;
      if (effect(m[1]!, callText(source, open)) === 'keeps') continue;
      const receiver = source.slice(Math.max(0, m.index - 24), m.index);
      sites.push({ file, method: m[1]!, inTransaction: !/this\.prisma\.\s*$/.test(receiver) });
    }
  }
  return { sites, helperIn };
}

/** The writes that end a membership, each revoking the keys through the helper. */
const REVOKING: Record<string, string[]> = {
  // Admin API: a status that is not active, and the removal.
  'organizations/organizations.service.ts': ['upsert', 'deleteMany'],
  // SCIM: active=false by PUT or PATCH, and DELETE.
  'scim/scim-users.service.ts': ['update'],
  // The products' organisation API: DELETE /:slug/members/:sub.
  'app-orgs/app-orgs-core.service.ts': ['delete'],
};

/**
 * Read by the scan as a write that may end a membership, and reviewed: it
 * does not. `writeMembership` writes `active`, or `pending` for a person who
 * is not an active member yet; an active member stays active
 * (app-org-team.spec.ts, "a direct add never takes an active member’s place").
 */
const NEVER_ENDS: Record<string, string[]> = {
  'app-orgs/app-orgs-core.service.ts': ['upsert'],
};

describe('writes that end a membership', () => {
  const { sites, helperIn } = endingWrites();
  const byFile = (file: string) => sites.filter((s) => s.file === file).map((s) => s.method);

  it('are the ones entered here, and no other', () => {
    const expected = new Set([...Object.keys(REVOKING), ...Object.keys(NEVER_ENDS)]);
    expect([...new Set(sites.map((s) => s.file))].sort()).toEqual([...expected].sort());
    for (const file of expected) {
      expect([file, byFile(file).sort()]).toEqual([
        file,
        [...(REVOKING[file] ?? []), ...(NEVER_ENDS[file] ?? [])].sort(),
      ]);
    }
  });

  it.each(Object.keys(REVOKING))('%s revokes the keys through the helper', (file) => {
    expect(helperIn.has(file)).toBe(true);
  });

  it('are made in a transaction, where the revoke and its event are made with them', () => {
    expect(sites.filter((s) => !s.inTransaction)).toEqual([]);
  });

  it('the scan tells a write that ends a membership from one that keeps it', () => {
    expect(effect('delete', '({ where })')).toBe('ends');
    expect(effect('deleteMany', '({ where })')).toBe('ends');
    expect(effect('update', "({ where, data: { status: 'inactive' } })")).toBe('ends');
    expect(effect('update', '({ where, data: { status } })')).toBe('ends');
    expect(effect('update', "({ data: { status: on ? 'active' : 'inactive' } })")).toBe('ends');
    expect(effect('upsert', "({ create: { status: 'active' }, update: { status: next } })")).toBe(
      'ends',
    );
    expect(effect('update', "({ where, data: { status: 'active', externalId } })")).toBe('keeps');
    expect(effect('updateMany', "({ where, data: { role: 'member' } })")).toBe('keeps');
    expect(effect('update', "({ data: { status: 'active' }, select: { status: true } })")).toBe(
      'keeps',
    );
    expect(effect('update', "({ data: { status: 'left' }, select: { status: true } })")).toBe(
      'ends',
    );
    expect(callText('f(a, g(b), c) + h()', 1)).toBe('(a, g(b), c)');
  });
});
