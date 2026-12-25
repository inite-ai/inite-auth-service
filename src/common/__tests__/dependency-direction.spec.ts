import * as fs from 'fs';
import * as path from 'path';
import {
  BELOW_FEATURES,
  commonToFeatureImports,
  cyclesOf,
  moduleEdgesOf,
  moduleGraph,
  sourceFiles,
  SRC,
} from './import-graph';

/**
 * `src/common` is below the features, and the Nest modules form no cycle.
 *
 * Nothing stops a shared helper from importing the feature it was written
 * for, and once it does, every module that uses the helper carries that
 * feature with it; two modules that import each other load in an order
 * nobody chose. Both compile and pass every other test. This is the ratchet
 * against them.
 *
 *  - A non-test file under `src/common` that imports from a folder other
 *    than `common`, `prisma` or `types` fails, unless the baseline lists
 *    that import.
 *  - A cycle in the `imports` of the `*.module.ts` files fails, unless the
 *    baseline lists it. `forwardRef(() => X)` counts as an import, and each
 *    use of it is listed too: it is how a cycle is made to load.
 *  - The baseline (`dependency-direction.baseline.json`) is today's
 *    exceptions. An entry that is no longer needed fails, so it is taken
 *    out; an entry dated after the baseline was cut fails, so none is put in.
 *
 * `eslint.config.mjs` holds the first rule at the keyboard
 * (`import-x/no-restricted-paths`); this holds it for folders added later
 * and for the exact imports the baseline excuses.
 */
const BASELINE = path.join(SRC, 'common/dependency-direction.baseline.json');
/** The day the baseline was cut. Nothing is added to it afterwards. */
const BASELINE_DATE = '2026-12-25';
/** How many exceptions of each kind there are today. Never raise one. */
const CEILING = { commonToFeature: 20, moduleCycles: 0, forwardRefs: 2 };

interface BaselineEntry {
  since: string;
  reason: string;
}
type Kind = keyof typeof CEILING;
type Baseline = Record<Kind, Record<string, BaselineEntry>>;

const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Baseline;

/** What is there today and not excused, and what is excused and no longer there. */
function against(kind: Kind, today: string[]): { unlisted: string[]; stale: string[] } {
  const listed = Object.keys(baseline[kind]);
  return {
    unlisted: today.filter((entry) => !listed.includes(entry)),
    stale: listed.filter((entry) => !today.includes(entry)),
  };
}

describe('src/common imports nothing above it', () => {
  const files = sourceFiles();

  it('reads the tree it is about', () => {
    expect(files.length).toBeGreaterThanOrEqual(300);
    expect(files).toContain('common/settings/settings.registry.ts');
    expect(files.filter((f) => f.includes('__tests__') || f.endsWith('.spec.ts'))).toEqual([]);
    for (const folder of BELOW_FEATURES) {
      expect(fs.existsSync(path.join(SRC, folder))).toBe(true);
    }
  });

  it('an import of a feature from src/common is in the baseline or fails', () => {
    expect(against('commonToFeature', commonToFeatureImports(files)).unlisted).toEqual([]);
  });

  it('sees such an import when there is one', () => {
    const tree: Record<string, string> = {
      'common/clock.ts':
        "import { x } from './duration';\nimport { PrismaService } from '../prisma/prisma.service';",
      'common/settings/defaults.ts':
        "import { scopes } from '../../oauth/scopes';\nexport * from '../../admin/roles';",
      'common/lazy.ts':
        "export const load = () => import('../auth/auth.service');\nimport type { S } from '../types/session';",
      'oauth/scopes.ts': "import { y } from '../common/clock';",
    };
    expect(commonToFeatureImports(Object.keys(tree), (file) => tree[file]!)).toEqual([
      'common/lazy.ts -> auth/auth.service',
      'common/settings/defaults.ts -> admin/roles',
      'common/settings/defaults.ts -> oauth/scopes',
    ]);
  });
});

describe('the Nest modules import each other in one direction', () => {
  const graph = moduleGraph();
  const arrow = (e: { from: string; to: string }) => `${e.from} -> ${e.to}`;

  it('reads the modules from the *.module.ts files', () => {
    expect(graph.modules.length).toBeGreaterThanOrEqual(26);
    expect(graph.modules.filter((m, i) => graph.modules.indexOf(m) !== i)).toEqual([]);
    const edges = graph.edges.map(arrow);
    for (const known of [
      'AppModule -> OAuthModule',
      'SessionModule -> OAuthModule',
      'OAuthModule -> AuthModule',
      'AuthModule -> IdentityModule',
    ]) {
      expect(edges).toContain(known);
    }
    // Every module but the root is imported by another: none is read and then lost.
    const imported = new Set(graph.edges.map((e) => e.to));
    expect(graph.modules.filter((m) => !imported.has(m))).toEqual(['AppModule']);
  });

  it('a cycle is in the baseline or fails', () => {
    expect(against('moduleCycles', cyclesOf(graph.edges)).unlisted).toEqual([]);
  });

  it('a forwardRef between modules is in the baseline or fails', () => {
    const forwardRefs = graph.edges.filter((e) => e.forwardRef).map(arrow);
    expect(against('forwardRefs', forwardRefs).unlisted).toEqual([]);
  });

  it('reads plain, forwardRef and configured imports', () => {
    const found = moduleEdgesOf(`
      @Global()
      @Module({
        imports: [AModule, forwardRef(() => BModule), CModule.forRoot({ imports: [Inner] })],
        providers: [Service],
      })
      export class XModule {}
      @Injectable()
      export class Service {}
    `);
    expect(found).toEqual({
      modules: ['XModule'],
      edges: [
        { from: 'XModule', to: 'AModule', forwardRef: false },
        { from: 'XModule', to: 'BModule', forwardRef: true },
        { from: 'XModule', to: 'CModule', forwardRef: false },
      ],
    });
  });

  it('finds a cycle of two, a longer one, and none in a tree', () => {
    const edges = (...pairs: string[]) =>
      pairs.map((p) => ({ from: p.split('>')[0]!, to: p.split('>')[1]! }));
    expect(cyclesOf(edges('A>B', 'B>C', 'A>C'))).toEqual([]);
    expect(cyclesOf(edges('B>A', 'A>B', 'B>C'))).toEqual(['A -> B -> A']);
    expect(cyclesOf(edges('C>A', 'A>B', 'B>C', 'B>A', 'D>D'))).toEqual([
      'A -> B -> A',
      'A -> B -> C -> A',
      'D -> D',
    ]);
  });
});

describe('the baseline only shrinks', () => {
  const graph = moduleGraph();
  const today: Record<Kind, string[]> = {
    commonToFeature: commonToFeatureImports(),
    moduleCycles: cyclesOf(graph.edges),
    forwardRefs: graph.edges.filter((e) => e.forwardRef).map((e) => `${e.from} -> ${e.to}`),
  };

  it.each(Object.keys(CEILING) as Kind[])('%s', (kind) => {
    const stale = against(kind, today[kind]).stale.map(
      (entry) => `${entry}: no longer an exception, take it out of the baseline`,
    );
    expect(stale).toEqual([]);
    for (const [entry, { since, reason }] of Object.entries(baseline[kind])) {
      expect({ entry, since }).toEqual({ entry, since: BASELINE_DATE });
      expect(reason.trim()).not.toBe('');
    }
    expect(Object.keys(baseline[kind]).length).toBeLessThanOrEqual(CEILING[kind]);
  });
});
