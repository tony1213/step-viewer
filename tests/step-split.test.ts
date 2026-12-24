import { describe, expect, it } from 'vitest';
import { MESH_PARAMS } from '../src/core/mesh-params';
import { importSplit, inProcessMesher, invert, multiply, planSplit, transformPoint, writePartFile, type Mat, type StepReader } from '../src/core/step-split';
import { entityParts, entityRefs, parseStepStructure } from '../src/core/step-structure';
import type { OcctResult } from '../src/core/types';

/** Synthetic AP214 assembly with real placements, units and colours (geometry is a stub). */
class StepFile {
  private next = 100;
  private readonly lines: string[] = [];
  readonly mm: number;
  readonly inch: number;

  constructor() {
    const mmUnit = this.complex(`LENGTH_UNIT ( ) NAMED_UNIT ( * ) SI_UNIT ( .MILLI., .METRE. )`);
    const dims = this.add(`DIMENSIONAL_EXPONENTS ( 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0 )`);
    const inchMeasure = this.add(`LENGTH_MEASURE_WITH_UNIT ( LENGTH_MEASURE ( 25.4 ), #${mmUnit} )`);
    const inchUnit = this.complex(`CONVERSION_BASED_UNIT ( 'INCH', #${inchMeasure} ) LENGTH_UNIT ( ) NAMED_UNIT ( #${dims} )`);
    const angle = this.complex(`NAMED_UNIT ( * ) PLANE_ANGLE_UNIT ( ) SI_UNIT ( $, .RADIAN. )`);
    const context = (unit: number) =>
      this.complex(
        `GEOMETRIC_REPRESENTATION_CONTEXT ( 3 ) GLOBAL_UNIT_ASSIGNED_CONTEXT ( ( #${angle}, #${unit} ) ) REPRESENTATION_CONTEXT ( 'NONE', 'WORKASPACE' )`,
      );
    this.mm = context(mmUnit);
    this.inch = context(inchUnit);
  }

  add(body: string): number {
    const id = this.next++;
    this.lines.push(`#${id} = ${body} ;`);
    return id;
  }

  complex(body: string): number {
    const id = this.next++;
    this.lines.push(`#${id} =( ${body} ) ;`);
    return id;
  }

  /** placement at `at` whose local x axis is `x` (z stays +Z) */
  placement(at: number[], x = [1, 0, 0]): number {
    const p = this.add(`CARTESIAN_POINT ( 'NONE', ( ${at.map((v) => v.toFixed(1)).join(', ')} ) )`);
    const z = this.add(`DIRECTION ( 'NONE', ( 0.0, 0.0, 1.0 ) )`);
    const xd = this.add(`DIRECTION ( 'NONE', ( ${x.map((v) => v.toFixed(1)).join(', ')} ) )`);
    return this.add(`AXIS2_PLACEMENT_3D ( 'NONE', #${p}, #${z}, #${xd} )`);
  }

  product(name: string, ctx: number) {
    const p = this.add(`PRODUCT ( '${name}', '${name}', '', ( #1 ) )`);
    const f = this.add(`PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE ( 'ANY', '', #${p}, .NOT_KNOWN. )`);
    const pd = this.add(`PRODUCT_DEFINITION ( 'UNKNOWN', '', #${f}, #2 )`);
    const pds = this.add(`PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE', #${pd} )`);
    const origin = this.placement([0, 0, 0]);
    const sr = this.add(`SHAPE_REPRESENTATION ( '${name}', ( #${origin} ), #${ctx} )`);
    this.add(`SHAPE_DEFINITION_REPRESENTATION ( #${pds}, #${sr} )`);
    return { pd, sr, origin, ctx };
  }

  /** a part whose (stub) solid has points `pts`, optionally coloured */
  part(name: string, ctx: number, pts: number[][], colour = false) {
    const prod = this.product(name, ctx);
    const verts = pts.map((pt) => this.add(`VERTEX_POINT ( 'NONE', #${this.add(`CARTESIAN_POINT ( 'NONE', ( ${pt.map((v) => v.toFixed(1)).join(', ')} ) )`)} )`));
    const shell = this.add(`CLOSED_SHELL ( 'NONE', ( ${verts.map((v) => `#${v}`).join(', ')} ) )`);
    const solid = this.add(`MANIFOLD_SOLID_BREP ( '${name}', #${shell} )`);
    const absr = this.add(`ADVANCED_BREP_SHAPE_REPRESENTATION ( '${name}', ( #${solid}, #${prod.origin} ), #${ctx} )`);
    this.add(`SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #${prod.sr}, #${absr} )`);
    let styled = 0;
    if (colour) {
      const rgb = this.add(`COLOUR_RGB ( '', 1.0, 0.0, 0.0 )`);
      const fill = this.add(`FILL_AREA_STYLE_COLOUR ( '', #${rgb} )`);
      const style = this.add(`PRESENTATION_STYLE_ASSIGNMENT ( ( #${fill} ) )`);
      styled = this.add(`STYLED_ITEM ( 'colour', ( #${style} ), #${solid} )`);
    }
    return { ...prod, solid, styled };
  }

  /** makes `item` (a solid or surface model) the geometry of `prod` */
  shape(prod: { sr: number; origin: number; ctx: number }, type: string, item: number): void {
    const rep = this.add(`${type} ( '', ( #${item}, #${prod.origin} ), #${prod.ctx} )`);
    this.add(`SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #${prod.sr}, #${rep} )`);
  }

  /** child placed at `at` (rotated so its x axis points along `x`) */
  use(parent: { pd: number; sr: number; origin: number; ctx: number }, child: { pd: number; sr: number; origin: number }, at: number[], x?: number[], reversed = false) {
    const nauo = this.add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE ( 'NAUO', ' ', '', #${parent.pd}, #${child.pd}, $ )`);
    const where = this.placement(at, x);
    // component first (most writers) or assembly first (e.g. SolidWorks)
    const [r1, r2, i1, i2] = reversed ? [parent.sr, child.sr, where, child.origin] : [child.sr, parent.sr, child.origin, where];
    const idt = this.add(`ITEM_DEFINED_TRANSFORMATION ( 'NONE', 'NONE', #${i1}, #${i2} )`);
    const rel = this.complex(
      `REPRESENTATION_RELATIONSHIP ('NONE','NONE', #${r1}, #${r2} ) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION ( #${idt} )SHAPE_REPRESENTATION_RELATIONSHIP( )`,
    );
    const pds = this.add(`PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE', #${nauo} )`);
    this.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION ( #${rel}, #${pds} )`);
  }

  bytes(): Uint8Array {
    const text = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA (( 'AUTOMOTIVE_DESIGN' ));\nENDSEC;\nDATA;\n${this.lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
    return new TextEncoder().encode(text);
  }
}

const near = (m: Mat, expected: number[]) => [...m].forEach((v, i) => expect(v).toBeCloseTo(expected[i], 9));

describe('entity access', () => {
  it('parses complex instances and finds references outside strings', () => {
    const f = new StepFile();
    const a = f.add(`CARTESIAN_POINT ( 'a #999 b', ( 0.0, 0.0, 0.0 ) )`);
    const c = f.complex(`REPRESENTATION_RELATIONSHIP ('x;y','', #5, #6 ) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION ( #7 )SHAPE_REPRESENTATION_RELATIONSHIP( )`);
    const { index } = parseStepStructure(f.bytes());
    const parts = entityParts(index, index.find(c));
    expect([...parts.keys()]).toEqual(['REPRESENTATION_RELATIONSHIP', 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION', 'SHAPE_REPRESENTATION_RELATIONSHIP']);
    expect(parts.get('REPRESENTATION_RELATIONSHIP')![0]).toEqual({ s: 'x;y' });
    const refs: number[] = [];
    entityRefs(index, index.find(a), refs);
    expect(refs).toEqual([]);
    entityRefs(index, index.find(c), refs);
    expect(refs).toEqual([5, 6, 7]);
  });
});

describe('planSplit', () => {
  const f = new StepFile();
  const bolt = f.part('BOLT', f.mm, [[0, 0, 0], [10, 0, 0], [0, 5, 0]], true);
  const plate = f.part('PLATE', f.inch, [[0, 0, 0], [2, 1, 0.5]]);
  const sub = f.product('SUB', f.mm);
  const top = f.product('TOP', f.mm);
  f.use(sub, bolt, [100, 0, 0], [0, 1, 0]); // rotated 90° about z
  f.use(sub, bolt, [0, 20, 0], undefined, true); // relationship written assembly-first
  f.use(top, sub, [0, 50, 0]);
  f.use(top, plate, [1000, 0, 0]);
  const structure = parseStepStructure(f.bytes());
  const plan = planSplit(structure);

  it('finds each part once with its number of occurrences', () => {
    expect(plan.parts.map((p) => [p.name, p.uses])).toEqual([
      ['BOLT', 2],
      ['PLATE', 1],
    ]);
    expect(plan.unplaced).toBe(0);
  });

  it('places occurrences in both relationship orientations and nested assemblies', () => {
    const [subNode, plateNode] = plan.roots[0].children;
    near(subNode.matrix, [1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0]);
    near(subNode.children[0].matrix, [0, -1, 0, 100, 1, 0, 0, 50, 0, 0, 1, 0]);
    near(subNode.children[1].matrix, [1, 0, 0, 0, 0, 1, 0, 70, 0, 0, 1, 0]);
    near(plateNode.matrix, [1, 0, 0, 1000, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(transformPoint(subNode.children[0].matrix, [10, 0, 0]).map((v) => Math.round(v))).toEqual([100, 60, 0]);
  });

  it('reads part bounds in millimetres (inch part scaled)', () => {
    expect([...plan.parts[0].box!]).toEqual([0, 0, 0, 10, 5, 0]);
    expect([...plan.parts[1].box!].map((v) => +v.toFixed(3))).toEqual([0, 0, 0, 50.8, 25.4, 12.7]);
    expect(plan.deflection).toBeGreaterThan(0);
  });

  it('writes self-contained part files with their colours and nothing of the assembly', () => {
    const text = new TextDecoder().decode(writePartFile(structure.index, plan.parts[0]));
    expect(text.startsWith('ISO-10303-21;')).toBe(true);
    expect(text.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);
    for (const s of ["PRODUCT ( 'BOLT'", 'SHAPE_DEFINITION_REPRESENTATION', 'SHAPE_REPRESENTATION_RELATIONSHIP', 'ADVANCED_BREP_SHAPE_REPRESENTATION', 'MANIFOLD_SOLID_BREP', 'STYLED_ITEM', 'COLOUR_RGB', 'SI_UNIT']) {
      expect(text).toContain(s);
    }
    for (const s of ["'PLATE'", "'SUB'", "'TOP'", 'NEXT_ASSEMBLY_USAGE_OCCURRENCE', 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION', 'ITEM_DEFINED_TRANSFORMATION']) {
      expect(text).not.toContain(s);
    }
  });

  it('meshes each part once and places every occurrence', async () => {
    // a fake OpenCascade returning one triangle per part file, at the part's origin
    let calls = 0;
    const reader: StepReader = {
      ReadStepFile: (): OcctResult => {
        calls++;
        return {
          success: true,
          root: { name: '', meshes: [0], children: [] },
          meshes: [{ name: 'x', attributes: { position: { array: [0, 0, 0, 10, 0, 0, 0, 5, 0] } }, index: { array: [0, 1, 2] }, brep_faces: [{ first: 0, last: 0, color: null }] }],
        };
      },
    };
    const { result } = await importSplit(structure, plan, { concurrency: 2, mesh: async (_s, file, params) => (await import('../src/core/step-split')).meshPartFile(reader, file, params) });
    expect(calls).toBe(2);
    expect(result.stats.split).toMatchObject({ parts: 2, failed: [], incomplete: [], unplaced: 0 });
    expect(result.root.name).toBe('TOP');
    expect(result.root.children.map((c) => c.name)).toEqual(['SUB', 'PLATE']);
    const sub = result.root.children[0];
    const firstBolt = result.meshes[sub.children[0].meshes[0]];
    expect([...firstBolt.position.slice(3, 6)].map((v) => Math.round(v))).toEqual([100, 60, 0]);
    // occurrences of one part share the index buffer
    expect(result.meshes[sub.children[1].meshes[0]].index).toBe(firstBolt.index);
    expect(new Set(result.meshes.map((m) => m.position.buffer)).size).toBe(result.meshes.length);
  });

  it('inverts placements exactly', () => {
    const m = plan.roots[0].children[0].children[0].matrix;
    near(multiply(m, invert(m)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
  });
});

describe('part bounds and meshing tolerance', () => {
  const f = new StepFile();
  const refs = (ids: number[]) => ids.map((id) => `#${id}`).join(', ');
  const point = (at: number[]) => f.add(`CARTESIAN_POINT ( 'NONE', ( ${at.map((v) => v.toFixed(1)).join(', ')} ) )`);

  // construction geometry as CAD systems write it: anywhere on the infinite line or plane, and beyond the trimmed face
  const cover = f.product('COVER', f.mm);
  const [v1, v2] = [[10, 20, 30], [50, 260, 90]].map((at) => f.add(`VERTEX_POINT ( 'NONE', #${point(at)} )`));
  const line = f.add(`LINE ( 'NONE', #${point([499000, 0, 0])}, #1 )`);
  const edge = f.add(`EDGE_CURVE ( 'NONE', #${v1}, #${v2}, #${line}, .T. )`);
  const plane = f.add(`PLANE ( 'NONE', #${f.placement([0, -6200, 0])} )`);
  const net = [[[0, 0, 0], [0, 0, 400]], [[90, 0, 0], [90, 0, 400]]].map((row) => `( ${refs(row.map(point))} )`).join(', ');
  const spline = f.add(
    `B_SPLINE_SURFACE_WITH_KNOTS ( 'NONE', 1, 1, ( ${net} ), .UNSPECIFIED., .F., .F., .F., ( 2, 2 ), ( 2, 2 ), ( 0.0, 1.0 ), ( 0.0, 1.0 ), .UNSPECIFIED. )`,
  );
  const faces = [plane, spline].map((surface) => f.add(`ADVANCED_FACE ( 'NONE', ( #${edge} ), #${surface}, .T. )`));
  const coverShell = f.add(`CLOSED_SHELL ( 'NONE', ( ${refs(faces)} ) )`);
  f.shape(cover, 'ADVANCED_BREP_SHAPE_REPRESENTATION', f.add(`MANIFOLD_SOLID_BREP ( 'NONE', #${coverShell} )`));

  // a faceted solid has no vertices: its loops list the points themselves
  const block = f.product('BLOCK', f.mm);
  const loop = f.add(`POLY_LOOP ( 'NONE', ( ${refs([[0, 0, 0], [30, 0, 0], [30, 20, 10]].map(point))} ) )`);
  const blockShell = f.add(`CLOSED_SHELL ( 'NONE', ( #${f.add(`FACE_SURFACE ( 'NONE', ( #${loop} ), #${plane}, .T. )`)} ) )`);
  f.shape(block, 'FACETED_BREP_SHAPE_REPRESENTATION', f.add(`FACETED_BREP ( 'NONE', #${blockShell} )`));

  const top = f.product('TOP', f.mm);
  f.use(top, cover, [0, 0, 0]);
  f.use(top, block, [1000, 0, 0]);
  const plan = planSplit(parseStepStructure(f.bytes()));

  it('takes the bounds from B-rep vertices, not from line anchors, placements or control points', () => {
    expect([...plan.parts[0].box!]).toEqual([10, 20, 30, 50, 260, 90]);
  });

  it('takes the bounds of faceted solids from their loops', () => {
    expect([...plan.parts[1].box!]).toEqual([0, 0, 0, 30, 20, 10]);
  });

  it('derives the tolerance from the size of the whole model', () => {
    expect(plan.deflection).toBeCloseTo((MESH_PARAMS.linearDeflection * (1020 + 260 + 90)) / 3, 9);
  });

  it('leaves the tolerance to OpenCascade when no part has vertices', async () => {
    const g = new StepFile();
    const ball = g.product('BALL', g.mm);
    const sphere = g.add(`SPHERICAL_SURFACE ( 'NONE', #${g.placement([0, 0, 0])}, 5.0 )`);
    const shell = g.add(`CLOSED_SHELL ( 'NONE', ( #${g.add(`ADVANCED_FACE ( 'NONE', ( ), #${sphere}, .T. )`)} ) )`);
    g.shape(ball, 'ADVANCED_BREP_SHAPE_REPRESENTATION', g.add(`MANIFOLD_SOLID_BREP ( 'NONE', #${shell} )`));
    const structure = parseStepStructure(g.bytes());
    const plan = planSplit(structure);
    expect(plan.parts[0].box).toBeNull();
    const used: (object | null)[] = [];
    const reader: StepReader = {
      ReadStepFile: (_bytes, params): OcctResult => {
        used.push(params);
        return {
          success: true,
          root: { name: '', meshes: [0], children: [] },
          meshes: [{ name: 'BALL', attributes: { position: { array: [0, 0, 0, 5, 0, 0, 0, 5, 0] } }, index: { array: [0, 1, 2] }, brep_faces: [{ first: 0, last: 0, color: null }] }],
        };
      },
    };
    await importSplit(structure, plan, inProcessMesher(async () => reader));
    expect(used).toEqual([{ ...MESH_PARAMS }]);
  });
});

describe('a part OpenCascade cannot mesh in one go', () => {
  const f = new StepFile();
  const prod = f.product('BOARD', f.mm);
  const shell = (name: string, x: number) =>
    f.add(`OPEN_SHELL ( '${name}', ( #${f.add(`VERTEX_POINT ( 'NONE', #${f.add(`CARTESIAN_POINT ( 'NONE', ( ${x}.0, 5.0, 0.0 ) )`)} )`)} ) )`);
  const model = f.add(`SHELL_BASED_SURFACE_MODEL ( 'NONE', ( #${shell('S1', 1)}, #${shell('S2', 2)}, #${shell('BAD', 3)} ) )`);
  const solid = f.add(`MANIFOLD_SOLID_BREP ( 'SOLID', #${shell('S4', 4)} )`);
  const line = f.add(`LINE ( 'NONE', #${f.add(`CARTESIAN_POINT ( 'NONE', ( 0.0, 0.0, 0.0 ) )`)}, #1 )`);
  const rep = f.add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION ( '', ( #${model}, #${solid}, #${line}, #${prod.origin} ), #${f.mm} )`);
  f.add(`SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #${prod.sr}, #${rep} )`);
  const structure = parseStepStructure(f.bytes());
  const plan = planSplit(structure);
  const part = plan.parts[0];

  it('cuts out single bodies', () => {
    const bodies = plan.bodies(part);
    expect(bodies.map((b) => b.item)).toContain(solid);
    const text = (keep: typeof bodies) => new TextDecoder().decode(writePartFile(structure.index, plan.slice(part, bodies, keep)));
    const first = text(bodies.slice(0, 1));
    expect(first).toContain("'S1'");
    for (const s of ["'S2'", "'BAD'", "'SOLID'"]) expect(first).not.toContain(s);
    const only = text(bodies.filter((b) => b.item === solid));
    expect(only).toContain("'SOLID'");
    expect(only).not.toContain('SHELL_BASED_SURFACE_MODEL');
    expect(parseStepStructure(new TextEncoder().encode(only)).defs.get(prod.pd)).toMatchObject({ solids: 1, shells: 0 });
  });

  it('is meshed in halves until only the bad body is missing', async () => {
    const reader: StepReader = {
      ReadStepFile: (bytes): OcctResult => {
        const text = new TextDecoder().decode(bytes);
        const names = text.includes("'BAD'") ? [] : ['S1', 'S2', 'S4'].filter((s) => text.includes(`'${s}'`));
        return {
          success: true,
          root: { name: '', meshes: [], children: [] },
          meshes: names.map((name) => ({ name, attributes: { position: { array: [0, 0, 0, 10, 0, 0, 0, 5, 0] } }, index: { array: [0, 1, 2] }, brep_faces: [{ first: 0, last: 0, color: null }] })),
        };
      },
    };
    const { result } = await importSplit(structure, plan, inProcessMesher(async () => reader));
    expect(result.meshes.map((m) => m.name).sort()).toEqual(['S1', 'S2', 'S4']);
    expect(result.stats.split).toMatchObject({ failed: [], incomplete: ['BOARD'] });
  });
});

describe('a body with faces OpenCascade cannot mesh', () => {
  const f = new StepFile();
  const prod = f.product('HOUSING', f.mm);
  const names = ['F1', 'F2', 'BAD', 'F4', 'F5', 'TAKER', 'F7'];
  const faces = names.map((n, i) => f.add(`ADVANCED_FACE ( '${n}', ( #${f.add(`VERTEX_POINT ( 'NONE', #${f.add(`CARTESIAN_POINT ( 'NONE', ( ${i}.0, 1.0, 0.0 ) )`)} )`)} ), #1, .T. )`));
  const shell = f.add(`CLOSED_SHELL ( 'NONE', ( ${faces.map((id) => `#${id}`).join(', ')} ) )`);
  const solid = f.add(`MANIFOLD_SOLID_BREP ( 'BODY', #${shell} )`);
  const rep = f.add(`ADVANCED_BREP_SHAPE_REPRESENTATION ( '', ( #${solid}, #${prod.origin} ), #${f.mm} )`);
  f.add(`SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #${prod.sr}, #${rep} )`);
  const structure = parseStepStructure(f.bytes());
  const plan = planSplit(structure);

  it('keeps every face it can mesh', async () => {
    // BAD leaves the whole file without triangles; TAKER silently drops F1 when meshed together with it
    const reader: StepReader = {
      ReadStepFile: (bytes): OcctResult => {
        const text = new TextDecoder().decode(bytes);
        const present = names.filter((n) => text.includes(`'${n}'`));
        const meshed = present.includes('BAD') ? [] : present.filter((n) => !(n === 'F1' && present.includes('TAKER')));
        return {
          success: true,
          root: { name: '', meshes: [], children: [] },
          meshes: meshed.length
            ? [
                {
                  name: meshed.join(','),
                  attributes: { position: { array: [0, 0, 0, 10, 0, 0, 0, 5, 0] } },
                  index: { array: meshed.flatMap(() => [0, 1, 2]) },
                  brep_faces: meshed.map((_, i) => ({ first: i, last: i, color: null })),
                },
              ]
            : [],
        };
      },
    };
    const { result } = await importSplit(structure, plan, inProcessMesher(async () => reader));
    const shown = result.meshes.flatMap((m) => m.name.split(',')).sort();
    expect(shown).toEqual(['F1', 'F2', 'F4', 'F5', 'F7', 'TAKER']);
    expect(result.stats.split).toMatchObject({ failed: [], incomplete: ['HOUSING'] });
  });
});

/**
 * OpenCascade stand-in: one mesh with a face per face name (`'name|`) in the file, nothing when `BAD` is
 * there; `DUD` comes back as a face without triangles.
 */
function faceReader(names: string[], seen: string[] = []): StepReader {
  return {
    ReadStepFile: (bytes): OcctResult => {
      const text = new TextDecoder().decode(bytes);
      seen.push(text);
      const present = names.filter((n) => text.includes(`'${n}|`));
      const meshed = present.includes('BAD') ? [] : present.filter((n) => n !== 'DUD');
      const faces = meshed.map((_, i) => ({ first: i, last: i, color: null }));
      if (meshed.length < present.length) faces.push({ first: meshed.length, last: meshed.length - 1, color: null });
      return {
        success: true,
        root: { name: '', meshes: [], children: [] },
        meshes: meshed.length
          ? [
              {
                name: meshed.join(','),
                attributes: { position: { array: [0, 0, 0, 10, 0, 0, 0, 5, 0] } },
                index: { array: meshed.flatMap(() => [0, 1, 2]) },
                brep_faces: faces,
              },
            ]
          : [],
      };
    },
  };
}

const shownFaces = (meshes: { name: string }[]) => meshes.flatMap((m) => m.name.split(',')).sort();

describe('a solid with voids too big for one OpenCascade run', () => {
  const f = new StepFile();
  const prod = f.product('HARNESS', f.mm);
  const pad = 'x'.repeat(330_000);
  const face = (name: string, i: number, padding = '') =>
    f.add(`ADVANCED_FACE ( '${name}|${padding}', ( #${f.add(`VERTEX_POINT ( 'NONE', #${f.add(`CARTESIAN_POINT ( 'NONE', ( ${i}.0, 1.0, 0.0 ) )`)} )`)} ), #1, .T. )`);
  const shell = (faces: number[]) => f.add(`CLOSED_SHELL ( 'NONE', ( ${faces.map((id) => `#${id}`).join(', ')} ) )`);
  // 64 faces of 330 kB: more than the 20 MB OpenCascade is given at once
  const outerNames = Array.from({ length: 64 }, (_, i) => `O${i}`);
  const outer = shell(outerNames.map((n, i) => face(n, i, pad)));
  const voidNames = [
    ['V1', 'V2'],
    ['V3', 'BAD'],
  ];
  const voids = voidNames.map((names) => f.add(`ORIENTED_CLOSED_SHELL ( 'NONE', *, #${shell(names.map((n, i) => face(n, i)))}, .F. )`));
  const solid = f.add(`BREP_WITH_VOIDS ( 'BODY', #${outer}, ( ${voids.map((v) => `#${v}`).join(', ')} ) )`);
  const rep = f.add(`ADVANCED_BREP_SHAPE_REPRESENTATION ( '', ( #${solid}, #${prod.origin} ), #${f.mm} )`);
  f.add(`SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #${prod.sr}, #${rep} )`);
  const structure = parseStepStructure(f.bytes());
  const plan = planSplit(structure);

  it('lists the faces of the outer shell and of the voids', () => {
    const [body] = plan.bodies(plan.parts[0]);
    expect(body.size).toBeGreaterThan(20 * 1024 * 1024);
    expect(plan.faces(body)!.map((b) => b.solid)).toEqual(Array(68).fill(structure.index.find(solid)));
  });

  it('meshes groups of its faces, never the whole solid, and loses only the bad face', async () => {
    const files: string[] = [];
    const names = [...outerNames, ...voidNames.flat()];
    const { result } = await importSplit(structure, plan, inProcessMesher(async () => faceReader(names, files)));
    expect(shownFaces(result.meshes)).toEqual(names.filter((n) => n !== 'BAD').sort());
    expect(result.stats.split).toMatchObject({ failed: [], incomplete: ['HARNESS'] });
    const has = (text: string, n: string) => text.includes(`'${n}|`);
    expect(files.some((t) => outerNames.every((n) => has(t, n)))).toBe(false);
    // the file with only one face of the first void: the solid becomes a surface model of that void
    const v2 = files.find((t) => names.filter((n) => has(t, n)).join() === 'V2')!;
    expect(v2).toContain(`#${solid} = SHELL_BASED_SURFACE_MODEL ( 'BODY', ( #${voids[0]} ) )`);
    expect(v2).not.toContain('BREP_WITH_VOIDS');
  });
});

describe('a surface model with one shell', () => {
  const f = new StepFile();
  const prod = f.product('PANEL', f.mm);
  const names = ['F1', 'BAD', 'F3', 'F4', 'DUD', 'F6'];
  const faces = names.map((n, i) => f.add(`ADVANCED_FACE ( '${n}|', ( #${f.add(`VERTEX_POINT ( 'NONE', #${f.add(`CARTESIAN_POINT ( 'NONE', ( ${i}.0, 1.0, 0.0 ) )`)} )`)} ), #1, .T. )`));
  const shell = f.add(`OPEN_SHELL ( 'NONE', ( ${faces.map((id) => `#${id}`).join(', ')} ) )`);
  const model = f.add(`SHELL_BASED_SURFACE_MODEL ( 'NONE', ( #${shell} ) )`);
  const rep = f.add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION ( '', ( #${model}, #${prod.origin} ), #${f.mm} )`);
  f.add(`SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #${prod.sr}, #${rep} )`);
  const structure = parseStepStructure(f.bytes());

  it('loses only its bad face, and does not isolate faces returned without triangles', async () => {
    const files: string[] = [];
    const { result } = await importSplit(structure, planSplit(structure), inProcessMesher(async () => faceReader(names, files)));
    expect(shownFaces(result.meshes)).toEqual(['F1', 'F3', 'F4', 'F6']);
    expect(result.stats.split).toMatchObject({ failed: [], incomplete: ['PANEL'] });
    // whole shell (nothing, because of BAD), F1 BAD F3, F1, BAD F3, BAD, F3, then F4 DUD F6 taken as it is
    expect(files.length).toBe(7);
    expect(files.filter((t) => t.includes("'DUD|"))).toHaveLength(2);
  });
});

describe('a body of points and curves', () => {
  const f = new StepFile();
  const prod = f.product('CABLE', f.mm);
  const shell = (name: string, x: number) =>
    f.add(`OPEN_SHELL ( 'NONE', ( #${f.add(`ADVANCED_FACE ( '${name}|', ( #${f.add(`VERTEX_POINT ( 'NONE', #${f.add(`CARTESIAN_POINT ( 'NONE', ( ${x}.0, 1.0, 0.0 ) )`)} )`)} ), #1, .T. )`)} ) )`);
  const model = f.add(`SHELL_BASED_SURFACE_MODEL ( 'NONE', ( #${shell('S1', 1)}, #${shell('S2', 2)} ) )`);
  const point = f.add(`CARTESIAN_POINT ( 'NONE', ( 0.0, 0.0, 0.0 ) )`);
  const line = f.add(`LINE ( 'NONE', #${point}, #${f.add(`VECTOR ( 'NONE', #${f.add(`DIRECTION ( 'NONE', ( 1.0, 0.0, 0.0 ) )`)}, 1.0 )`)} )`);
  const wires = f.add(`GEOMETRIC_SET ( 'WIRES|', ( #${point}, #${line} ) )`);
  const rep = f.add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION ( '', ( #${model}, #${wires}, #${prod.origin} ), #${f.mm} )`);
  f.add(`SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #${prod.sr}, #${rep} )`);
  const structure = parseStepStructure(f.bytes());
  const plan = planSplit(structure);

  it('has no faces to cut out', () => {
    const bodies = plan.bodies(plan.parts[0]);
    expect(bodies.map((b) => plan.faces(b)?.length)).toEqual([1, 1, 0]);
  });

  it('is not reported missing when it gives no triangles', async () => {
    // a file with more than one body fills the heap: every body is meshed alone
    const reader: StepReader = {
      ReadStepFile: (bytes): OcctResult => {
        const text = new TextDecoder().decode(bytes);
        const present = ['S1', 'S2', 'WIRES'].filter((n) => text.includes(`'${n}|`));
        const one = present.length === 1 && present[0] !== 'WIRES';
        return faceReader(['S1', 'S2']).ReadStepFile(one ? bytes : new Uint8Array(), null) as OcctResult;
      },
    };
    const { result } = await importSplit(structure, plan, inProcessMesher(async () => reader));
    expect(shownFaces(result.meshes)).toEqual(['S1', 'S2']);
    expect(result.stats.split).toMatchObject({ failed: [], incomplete: [] });
  });
});
