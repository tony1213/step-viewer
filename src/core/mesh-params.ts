/**
 * Triangulation parameters passed to OpenCascade (BRepMesh).
 * `linearDeflection` is relative to the size of the whole model. With 0.001 (occt-import-js's default), freeform
 * covers a few centimetres wide in a 1 m assembly look lumpy: the vertex normals come from the triangles, not from
 * the surface, so the shading shows how coarse the mesh is. 0.0003 takes hardly longer and makes 10–20 % more
 * triangles, as small features are limited by `angularDeflection` anyway; only cable harnesses, all long bends, get
 * up to twice as many.
 */
export const MESH_PARAMS = {
  linearUnit: 'millimeter',
  linearDeflectionType: 'bounding_box_ratio',
  linearDeflection: 0.0003,
  angularDeflection: 0.5,
} as const;

/**
 * BRepMesh never lets a curve segment turn more than `angularDeflection`, so a polyline whose
 * vertices lie on a circle but with bigger steps (rectangle, octagon, ...) is a polygon, not a circle.
 */
export const MAX_ARC_STEP = MESH_PARAMS.angularDeflection + 0.02;
