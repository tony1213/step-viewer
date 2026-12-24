import { describe, expect, it } from 'vitest';
import { refineNormals } from '../src/core/normals';
import { convertMesh } from '../src/core/pipeline';

type P = [number, number, number];

/** what occt-import-js delivers: the triangle normals around each vertex, weighted by area */
function areaNormals(position: number[], index: number[]): Float32Array {
  const n = new Float32Array(position.length);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]].map((v) => position.slice(3 * v, 3 * v + 3));
    const u = b.map((x, i) => x - a[i]);
    const v = c.map((x, i) => x - a[i]);
    const g = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (let k = 0; k < 3; k++) g.forEach((x, i) => (n[3 * index[t + k] + i] += x));
  }
  for (let v = 0; v < n.length; v += 3) {
    const l = Math.hypot(n[v], n[v + 1], n[v + 2]) || 1;
    for (let i = 0; i < 3; i++) n[v + i] /= l;
  }
  return n;
}

/** angle in degrees between the normal of vertex `v` and `to` */
function off(normal: ArrayLike<number>, v: number, to: P): number {
  const dot = normal[3 * v] * to[0] + normal[3 * v + 1] * to[1] + normal[3 * v + 2] * to[2];
  return (Math.acos(Math.min(1, dot / Math.hypot(...to))) * 180) / Math.PI;
}

/** triangles around vertex 0, which lies in the middle of the others */
const fan = (count: number) => Array.from({ length: count }, (_, k) => [0, k + 1, ((k + 1) % count) + 1]).flat();

describe('refineNormals', () => {
  it('is exact on a sphere, even between needle-like triangles', () => {
    // the top of a sphere of radius 100, with neighbours at 1 to 30 mm and very uneven angles
    const ring = [[30, 0], [1, 12], [28, 20], [2, 95], [30, 170], [1, 181], [25, 350]];
    const on = ([r, deg]: number[]): P => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180), Math.sqrt(1e4 - r * r)];
    const position = [[0, 0, 100], ...ring.map(on)].flat();
    const normal = areaNormals(position, fan(ring.length));
    expect(off(normal, 0, [0, 0, 1])).toBeGreaterThan(2);
    refineNormals(position, fan(ring.length), normal);
    expect(off(normal, 0, [0, 0, 1])).toBeLessThan(0.05);
  });

  it('is exact on a cylinder, whichever way its strips are split', () => {
    // six lines along the axis, 25 degrees apart; every strip is split along the same diagonal
    const at = (k: number): P => [10 * Math.cos((k * 25 * Math.PI) / 180), 10 * Math.sin((k * 25 * Math.PI) / 180), 0];
    const position = Array.from({ length: 6 }, (_, k) => [...at(k), at(k)[0], at(k)[1], 40]).flat();
    const index = Array.from({ length: 5 }, (_, k) => [2 * k, 2 * k + 2, 2 * k + 3, 2 * k, 2 * k + 3, 2 * k + 1]).flat();
    const average = areaNormals(position, index);
    expect(off(average, 4, at(2))).toBeGreaterThan(4);
    // convertMesh applies it to what occt-import-js returns
    const { normal } = convertMesh({
      name: 'pin',
      attributes: { position: { array: position }, normal: { array: [...average] } },
      index: { array: index },
      brep_faces: [{ first: 0, last: 9, color: null }],
    });
    for (const k of [1, 2, 3, 4]) for (const v of [2 * k, 2 * k + 1]) expect(off(normal!, v, at(k))).toBeLessThan(0.05);
  });

  it('leaves out a tiny triangle that is folded over', () => {
    // sizes as in a real cover: the folded triangle has the shortest edges and would outweigh all others
    const position = [0, 0, 0, 14, 0, 0.1, -10, 9, 0.1, -10, -9, 0.1, 0.25, 0.1, 0, 0.1, 0.25, 0];
    const index = [...[0, 1, 2], ...[0, 2, 3], ...[0, 3, 1], ...[0, 5, 4]];
    const normal = areaNormals(position, index);
    refineNormals(position, index, normal);
    expect(off(normal, 0, [0, 0, 1])).toBeLessThan(1);
  });

  it('keeps the average where a vertex has no usable triangle', () => {
    const position = [0, 0, 0, 0, 0, 0, 5, 0, 0, 5, 5, 0];
    const normal = Float32Array.from([0, 0, 1, 0, 1, 0, 0, 0, 1, 1, 0, 0]);
    refineNormals(position, [0, 1, 2], normal);
    expect([...normal]).toEqual([0, 0, 1, 0, 1, 0, 0, 0, 1, 1, 0, 0]);
  });
});
