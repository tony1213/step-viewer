# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A browser-only viewer for mechanical STEP / IGES / BREP files, built with Vite, TypeScript, three.js and occt-import-js (OpenCascade compiled to WebAssembly).
- Models are parsed inside the browser and never uploaded.
- All user-facing text is Chinese: UI, toasts, the README, and `Error` messages, which `App.showError` shows as toasts even when they are thrown in a worker or in `src/core`. Code comments and identifiers are English.
- The scope is deliberately web-only: no CLI launcher and no desktop file-type integration.

## Commands

```bash
npm run dev                                 # Vite dev server on http://127.0.0.1:5280
npm start                                   # vite build (no typecheck) + vite preview on 127.0.0.1:5280, opens the browser
npm test                                    # vitest run; real-file tests are skipped unless the env vars below are set
npx vitest run tests/edges.test.ts          # a single test file
npx vitest run -t "drops B-rep faces"       # tests whose name matches
npm run typecheck                           # tsc on tsconfig.json (src, DOM) and tsconfig.node.json (tests + src/core, no DOM)
npm run build                               # typecheck + vite build → dist/
STEP_SAMPLE=/path/model.STEP npm test       # acceptance on a real file, including part-by-part vs whole-file comparison
STEP_SAMPLE_LARGE=/path/big.STEP npm test   # part-by-part import of a file too big for one pass (takes minutes)
```

- **Toolchain:** TypeScript v7 (native `tsc`); vitest 5 needs Node ≥ 22.12, and CI uses Node 24.
  - There is no linter, so `npm run typecheck` is the static check. Vitest does not type-check.
  - The tsconfigs are strict, with `noUnusedLocals`, `noUnusedParameters` and `verbatimModuleSyntax` (type-only imports need `import type`). A type error fails `npm run build`, and with it the deploy.
- **CAD files stay out of the repo:** `*.step`, `*.stp`, `*.iges`, `*.igs`, `*.brep`, `*.brp` and `*.glb` are gitignored. Samples live outside the repo and are usually proprietary.

**URL parameters** (handled in `src/main.ts`):
- `?model=<url>&name=<file>` fetches and opens a model. A file placed in `dist/` for this is deleted by the next build.
  - This is also the share link. When the 打开链接 panel has opened a model, `App` writes `?model=` into the address bar (`pageAddress` in `src/remote.ts`); opening a local file removes it again.
  - The other server must allow CORS. The deployed site is HTTPS, so it cannot fetch `http://` links.
  - Feishu and cloud-drive links never allow CORS (they lead to a page or a login), so `resolveModelUrl` turns them down up front with a hint (`CLOUD_DRIVES`).
- `?debug` exposes `window.stepViewer` (the App) and `window.stepViewerPick(x, y)` for browser automation.
- `?split=1` forces part-by-part reading; `?split=0` disables it.

**Checking a load in a real browser** (also the way to measure parse speed):
- Run `npm run build`, then `vite preview` on a port other than 5280.
- Open the page with `?debug` in headless Chrome. Hand the file to `#file-input` with the CDP command `DOM.setFileInputFiles`; this is the same path as the 打开文件 button.
- `window.stepViewer.model` is set once the load has finished; its `stats` hold the timings, triangle count, `hierarchy` and `split` outcome. Errors appear in `#toast`.
- Attach CDP to the page only, without enabling `Debugger`. A debugger disables WASM tier-up, so a tab with one attached (for example Claude in Chrome) parses about 5× slower.

## Deployment

**Pushing to `main` publishes the public site.** `.github/workflows/deploy.yml` runs `npm ci`, `npm test` and `npm run build`, then deploys `dist/` to GitHub Pages at https://tony1213.github.io/step-viewer/.
- The deploy step is retried inside the job, because deploy-pages sometimes doesn't find the artifact yet (actions/deploy-pages#451).
- If a deploy still fails, start a fresh run with `gh workflow run deploy.yml`. Re-running the failed job uploads a second artifact and then fails on finding two.

**Keep every URL relative.** `vite.config.ts` sets `base: './'`, so one build works both at `/` locally and under `/step-viewer/`.
- Workers: `new URL('./x.worker.ts', import.meta.url)`.
- The WASM file: a `?url` import.

## Architecture

### Load pipeline

1. **`src/main.ts` (`App`)** wires the toolbar, tree, panels and shortcuts. It takes a file from the picker, from drag and drop, or from a link (the 打开链接 panel or `?model=`, downloaded by `src/remote.ts`), and hands it to `ModelLoader`.
   - Every load gets a number (`loadSeq`). 取消 or a newer load aborts the download and terminates the worker; a stale load must not touch the UI.
2. **`ModelLoader` (`src/loader.ts`)** starts a fresh `occt.worker` per file, so the WASM heap is released afterwards. It relays stage and progress messages (`src/worker/protocol.ts`), and cancelling terminates the worker.
3. **`src/worker/occt.worker.ts`** loads OpenCascade and parses the STEP product structure itself (`core/step-structure.ts`). It then reads the whole file, or goes part by part (see below).
   - The result is an `ImportResult` (`core/types.ts`): `MeshData[]`, a `SceneNode` tree and stats.
   - Its typed-array buffers are transferred to the main thread, not copied.
   - occt-import-js ships no types: `src/types/occt-import-js.d.ts` declares the module, and `OcctResult` (`core/types.ts`) the shape of what it returns.
4. **`src/viewer/model.ts` (`Model`)** turns the tree into three.js groups, display modes and section caps.
   - `Viewer` owns the renderer, both cameras, the controls and the up axis.
   - Left-drag rotation is `Viewer`'s own (`src/viewer/orbit.ts`): free rotation about the model point under the press (`viewer.pivotAt`, which `App` answers with `pick`), else about the orbit target. OrbitControls only pans and zooms (`enableRotate = false`).
   - `camera.up` always follows the camera's screen-up, so the `lookAt` in `OrbitControls.update` never turns the view. Camera animations slerp the quaternion: standard views and the axis gizmo end upright, while F, Z and double-click keep the roll.
   - `Viewer` renders on demand only. After changing anything visible, call `viewer.requestRender()`; screenshots use `renderNow()`.
   - `picking` (BVH), `measure`, `section`, `explode` and `export` all operate on the `Model`.
   - The page skeleton (toolbar, panels, help) is static markup in `index.html`. `App` looks elements up by id with `$()`, which throws when one is missing, and routes clicks on `[data-action]` elements through `runAction`.
   - The toolbar stays on one row down to 1366 px only because `style.css` compacts it below 1440 px (打开链接 shrinks to its icon). Re-measure after adding toolbar buttons.

### Invariants that span several files

- **Geometry is in model space, in mm.**
  - `MeshData.position` is already placed, and scene-tree nodes carry no transforms.
  - Explode only offsets groups.
  - Measurements keep their points in mesh coordinates and are re-evaluated after an explode.
  - The up axis only orients the standard views (rotation is free); the model itself is never rotated.
  - GLB export scales to metres and rotates the chosen up axis to +Y.
- **B-rep faces are triangle ranges.** `MeshData.faceRanges` holds one inclusive `[first, last]` pair per B-rep face.
  - Picking (`findFace`), face highlighting, per-face colours, the area and perimeter in `core/geom.ts`, and edge extraction all rely on these ranges.
  - Never reorder or modify `index` in place. The picking BVH is built with `computeBoundsTree({ indirect: true })` for this reason. In a part-by-part import, all occurrences of a part also share one `index`, `faceRanges` and `faceColors` array.
  - Faces that OpenCascade failed to triangulate come back as empty ranges (`last = first - 1`, so `-1` for a mesh without any triangles). `convertMesh` drops them; otherwise -1 wraps to 2^32-1 in the `Uint32Array` and edge extraction hangs.
- **Edges are B-rep face boundaries, not angle-threshold feature edges** (`core/edges.ts`).
  - Vertices are welded by quantized position, then each face's boundary segments are kept.
  - Circles and arcs are detected from the resulting polylines; the measure tool snaps to them.
  - The same pass sets `MeshData.closed` (every edge shared by exactly two faces). Section caps and single-sided materials are used only for closed meshes.
  - `MAX_ARC_STEP` is derived from `MESH_PARAMS.angularDeflection` (`core/mesh-params.ts`). Changing the triangulation parameters therefore also changes circle detection, and the arc correction in `faceMetrics` that makes face areas and perimeters match SolidWorks.
- **A coarse mesh shows up as lumpy shading.** The vertex normals come from the triangles, not from the surface.
  - `MESH_PARAMS.linearDeflection` and `refineNormals` (`core/normals.ts`, called by `convertMesh`) decide how smooth freeform faces look. Read the [case study](#case-study-rough-shading-on-curved-surfaces) at the end of this file before changing either.
  - OpenCascade makes no edge segment shorter than about a tenth of the linear deflection. A far too coarse one therefore also turns small holes into hexagons, which are no longer detected as circles.
- **The assembly tree is rebuilt from the STEP file.** occt-import-js flattens everything below the first assembly level.
  - `core/step-structure.ts` reads the product structure (NAUO links) and predicts the order in which OpenCascade emits meshes.
  - It checks that prediction against the mesh names and rebuilds the real tree.
  - `stats.hierarchy` records the outcome: `'step'`, `'partial'`, or `'flat'` when it falls back to OpenCascade's tree.
- **Never turn a whole STEP file into one string.** V8 strings end at about 537 million characters, and files can be larger.
  - `StepIndex` (`core/step-structure.ts`) holds the bytes; every scan works on them.
  - `latin1` decodes single statements.
- **`src/core` is pure and DOM-free.**
  - `tsconfig.node.json` type-checks it without the DOM lib.
  - The same code runs in workers, on the main thread and in Node tests.
  - Browser-only code (for example the Web Worker pool) belongs in `src/worker`.
  - Any module a test imports is type-checked under `tsconfig.node.json` too. `src/remote.ts` is therefore DOM-free as well: the page address is passed in.

### Large STEP files: part-by-part import

OpenCascade's WASM heap is capped at 2 GB, and it needs roughly 35 MB of heap per MB of STEP. Above about 40–60 MB a whole-file read fills the heap, and BRepMesh then silently produces no triangles. `occt.worker.ts` handles this as follows:

- **Files over 30 MB (`SPLIT_ABOVE`) go through `core/step-split.ts`:**
  - `planSplit` cuts each part into a standalone STEP file (`writePartFile`): the entity closure of its shape representations, plus their styled items.
  - `importSplit` meshes each unique part once through a `Mesher`: up to 4 nested `mesh.worker`s. `inProcessMesher` is used instead in Node tests, and in the browser when fewer than 2 helpers fit (CPU cores, `deviceMemory`) or the plan needs only one OpenCascade run (`SplitPlan.pieces`). A single big part, such as a CATIA "AllCATPart" export, still gets helpers for its pieces.
  - Parts are meshed with an absolute deflection derived from the whole assembly's bounding box (`SplitPlan.deflection`), so they match a whole-file read. A per-part `bounding_box_ratio` would mesh small parts far more finely.
  - **Grouping:** a part over 20 MB (`PIECE_MAX`) is meshed as several groups of its solids and shells (`SplitPlan.bodies` / `slice`). A single solid or shell over 20 MB is meshed as groups of its faces right away; trying it whole would only fill the heap.
  - **Halving bodies:** a part or group that yields no mesh is retried in halves, because one bad body makes OpenCascade mesh nothing. A body without faces or surfaces (for example a `GEOMETRIC_SET` of points and curves) yields no mesh by nature and is not counted as missing.
  - **Halving faces:** a single body that fails is then retried in halves of its faces (`SplitPlan.faces`: the outer shell and voids of a solid, the shell of a surface model).
    - A face whose edges do not lie on its surface leaves the whole body empty, and can leave good faces out of the result, so a face group must also return at least as many faces as it holds (`PartMeshes.faces`; OpenCascade splits some faces while healing, so it can return more).
    - Faces returned without triangles count as returned. They fail alone too, and isolating each one costs dozens of runs; a whole-file read leaves them out the same way.
  - **Slicing a solid:** a file with only some faces of a solid writes the solid as a `SHELL_BASED_SURFACE_MODEL` of the shells that keep faces. Left as a solid, OpenCascade can drop all of it, for example when only faces of a void are kept.
  - **Limits:** `MAX_RETRIES` caps the OpenCascade runs per part. Parts that still lack bodies or faces are listed in `stats.split.incomplete`.
  - The part bounds come from B-rep vertices only (`VERTEX_POINT`, and `POLY_LOOP` for faceted solids). Any other point can lie far off the part and make the deflection several times too coarse (see the [case study](#case-study-rough-shading-on-curved-surfaces)).
  - Each occurrence is then placed via NAUO → CDSR → representation relationship → `ITEM_DEFINED_TRANSFORMATION`, with unit conversion such as inches to mm.
- **Files up to 60 MB (`WHOLE_MAX`)** are read whole instead if any occurrence's placement cannot be read, unless `?split=1` forced the split.
- **A whole-file read that yields 0 triangles** is retried part by part, unless `?split=0`.
- **Memory:** a `mesh.worker` meshing one group (at most 20 MB of STEP) needs up to about 1.3 GB of WebAssembly heap. Loading a 600 MB file takes Chrome to about 8 GB in total, so machines with little memory may not manage it.
- **Finding missing faces:** OpenCascade fails silently. A file can come back without any triangles, or single faces inside a mesh can have empty ranges.
  - To find the bad bodies or faces, mesh each one alone in Node: `meshPartFile` on `writePartFile(ix, plan.slice(part, [...bodies, ...plan.faces(body)!], [body, face]))`.
  - A typical bad face is a `PLANE` whose B-spline edges lie clearly further from the plane than the file's `UNCERTAINTY_MEASURE`. That is an error in the file, and the viewer cannot repair it.
- **SolidWorks convention:** it writes the assembly as `rep_1` of the placing relationship. The transform's direction is therefore decided by which representation belongs to the child.

### Tests

- **Synthetic unit tests:** most of `tests/*.test.ts` covers `src/core` with synthetic data. `tests/remote.test.ts` downloads from a local `node:http` server.
  - `tests/step-split.test.ts` builds STEP text with a small in-file builder (`StepFile`). It stands in for OpenCascade with stub `ReadStepFile` readers that answer by the names written into each part file, so the grouping and halving logic runs without WASM.
- **Real-file tests:** `tests/sample.test.ts` runs OpenCascade in Node on the files named by `STEP_SAMPLE` / `STEP_SAMPLE_LARGE`.
  - The reference assembly is `升降机构组件-V1.STEP`. For it, the test asserts a face with SolidWorks' measured area 41759.59 mm² and perimeter 899.38 mm.
  - It also checks that part-by-part placement matches the whole-file read within 0.5 mm.
  - Re-run these after changing geometry, edges, tessellation or STEP parsing, and after upgrading occt-import-js: the tree rebuild depends on the order in which it emits meshes.

## Conventions

- Commit messages: `feat: …`, `fix: …`, `ci: …`, `docs: …`, with the description in Chinese.
- Dev and preview servers bind to 127.0.0.1:5280 only.
- Warnings about parts without meshes (未能生成网格 / 显示不完整) exist twice: as a toast in `src/main.ts` and in the model panel in `src/ui/info-panel.ts`. Change both.

## Case study: rough shading on curved surfaces

Written for other projects as well: it applies to any viewer that shows CAD surfaces as triangles, above all with OpenCascade. Names in brackets are where this repo solves it.

**Symptom:** in an 827 MB STEP assembly 1.4 m tall, the freeform covers of a robot arm (45–75 mm wide) showed irregular triangular patches of light and dark, and edges of inner parts came through the covers. Flat and cylindrical parts looked right. The file, the GPU and the lighting were fine; there were three separate causes:

| What you see | Cause | Fix |
|---|---|---|
| Lumpy patches; inner parts come through, as the mesh is up to 2.6 mm off the surface | The linear deflection (chord tolerance) is a fraction of the bounding box, and the box was far too big: 4.67 mm instead of 1.03 mm | Build the box only from points that lie on the part: `VERTEX_POINT`, and `POLY_LOOP` for faceted solids (`PartCutter` in `core/step-split.ts`) |
| Still lumpy with the right box | occt-import-js's default of 0.001 × the average box edge is about 1 mm here, too coarse for a cover 5 cm wide | 0.0003 × the average box edge, 0.3 mm here (`core/mesh-params.ts`) |
| Fine streaks on gently curved areas, left over after refining the mesh | Vertex normals averaged by triangle area. OpenCascade fills such areas with needle-like triangles whose normals are far off | Per vertex, sum the cross products a × b of each triangle's two edges there, not normalised, each divided by \|a\|² \|b\|² (N. Max, 1999). Leave out triangles that face away from the average (`refineNormals` in `core/normals.ts`) |

- **Why the box was too big:** many `CARTESIAN_POINT`s of a STEP file are not on the part: origins of planes and cylinders (up to 6.2 m away here), anchors of `LINE`s, and spline control points. Other assemblies came out 2.8 to 5.3 times too coarse for the same reason.
- **Result on the worst cover:** pixels more than 3 of 255 brightness levels off a very fine mesh fell from 10.1 % (4.67 mm) to 6.1 % (1.03 mm) and 0.8 % (0.3 mm). The new normals then cut the streaks from 17 levels to 1.
- **Cost:** 2.2 → 3.6 million triangles here, with the same load time and rotation speed: reading the STEP file dominates the load, and the 11,000 draw calls dominate each frame. The finer ratio alone usually adds 10–20 % triangles, up to 100 % for cable harnesses.
- **What did not help:**
  - A finer angular deflection: 50–70 % more triangles on the covers, no visible gain.
  - Smoothing the normals, also across tangent faces.
  - Weighting triangles by their shape, capping the correction, or leaving out every triangle more than 60° off the average. Streaks remained each time, because the needles only cancel out together.
- **How to check:**
  - Compare the tolerance in use with the one that follows from the size of the finished mesh. Comparing positions alone misses the error, because a coarse mesh is still in the right place.
  - Render the same view with a much finer mesh and compare the brightness.
  - Compare rotation speed by switching the variants within one page; separate loads differ by up to 40 %.
- **Not every oddity is a rendering fault.** Two small bars sticking out of a cover and a screw floating beside the arm remained, and both are real: the bars stick out by 7 mm, over 20 times the tolerance, and the STEP file itself places the screw there. Check this before changing the viewer.
