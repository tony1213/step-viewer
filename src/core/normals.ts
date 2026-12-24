/**
 * Replaces the vertex normals of occt-import-js, in place, by better ones from the same triangles.
 *
 * occt-import-js averages the triangle normals around a vertex by area. OpenCascade fills gently curved faces with
 * needle-like triangles whose normals are far off, so that average leaves streaks across them. Here a triangle counts
 * with 1 / (a² b²), a and b being its edges at the vertex (N. Max, "Weights for Computing Vertex Normals from Facet
 * Normals", 1999): the errors around the vertex cancel out, completely so on spheres and cylinders, whatever the
 * shape of the triangles.
 *
 * Triangles that face away from the average are left out: OpenCascade folds a few tiny ones over, and with these
 * weights a tiny one can outweigh all others. A stricter limit brings the streaks back, because the needles only
 * cancel out together.
 */
export function refineNormals(position: ArrayLike<number>, index: ArrayLike<number>, normal: Float32Array): void {
  const sum = new Float64Array(normal.length);
  const add = (v: number, x: number, y: number, z: number, weight: number) => {
    if (!(x * normal[v] + y * normal[v + 1] + z * normal[v + 2] > 0)) return;
    sum[v] += x * weight;
    sum[v + 1] += y * weight;
    sum[v + 2] += z * weight;
  };
  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = 3 * index[t];
    const b = 3 * index[t + 1];
    const c = 3 * index[t + 2];
    const ux = position[b] - position[a];
    const uy = position[b + 1] - position[a + 1];
    const uz = position[b + 2] - position[a + 2];
    const vx = position[c] - position[a];
    const vy = position[c + 1] - position[a + 1];
    const vz = position[c + 2] - position[a + 2];
    // squared edge lengths
    const ab = ux * ux + uy * uy + uz * uz;
    const ac = vx * vx + vy * vy + vz * vz;
    const bc = (vx - ux) ** 2 + (vy - uy) ** 2 + (vz - uz) ** 2;
    if (!(ab > 0 && ac > 0 && bc > 0)) continue;
    const x = uy * vz - uz * vy;
    const y = uz * vx - ux * vz;
    const z = ux * vy - uy * vx;
    add(a, x, y, z, 1 / (ab * ac));
    add(b, x, y, z, 1 / (ab * bc));
    add(c, x, y, z, 1 / (ac * bc));
  }
  for (let v = 0; v < sum.length; v += 3) {
    const l = Math.sqrt(sum[v] * sum[v] + sum[v + 1] * sum[v + 1] + sum[v + 2] * sum[v + 2]);
    if (!(l > 0)) continue; // no usable triangle: keep the average
    normal[v] = sum[v] / l;
    normal[v + 1] = sum[v + 1] / l;
    normal[v + 2] = sum[v + 2] / l;
  }
}
