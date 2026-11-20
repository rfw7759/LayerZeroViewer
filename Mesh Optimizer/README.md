# Mesh Optimizer

Browser tool that turns a (huge) CAD OBJ into the compact, viewer-ready GLB format used by the
Home Page Demo — the same pipeline that produced `rdp-600-web.glb` (613 MB OBJ → ~5.8 MB GLB).

**Run:** serve the repo over HTTP (e.g. `npx http-server` at the repo root) and open
`Mesh Optimizer/index.html`. Drop an `.obj` (plus its `.mtl` if it has one), click **Optimize**,
then download the `.glb` and `.pieces.bin` pair.

## What it does (mirrors `viewer/convert_assembly_to_glb.py` + the web pass)

1. **Streaming OBJ parse** — handles multi-hundred-MB files without loading them into memory at once.
2. **Piece detection** — union-find over triangle connectivity, then position welding within the same
   `g` group (KeyShot splits one part into many patches at hard edges / colour changes).
3. **Materials** — with an MTL: name rules (copper, powder coat, glass, steel…) + `Kd` colours, glass
   split into a separate `<name> (glass)` mesh, exterior sheet detection (paint flag). Without an MTL:
   size rules (long parts = painted frame, small parts = steel hardware).
4. **Baked vertex attributes** — `_EXPLODE` (piece centre − assembly centre), `_PIECE` (stable id),
   `_BASECOLOR` / `_PBR` (sRGB + metal/rough/paint bytes), int16 normals.
5. **Web pass** — meshopt simplification (default: keep 10% of triangles), position quantization to
   int16 (`KHR_mesh_quantization`, dequantize transform on each node), `EXT_meshopt_compression`
   (vertex codec v0 for the three.js r160 decoder the viewers use).
6. **`.pieces.bin` sidecar** — exact full-detail piece bounding boxes (6×float32) + owning mesh byte,
   so the viewer's measurements and breakdown stay true after decimation.

## Using the output

Copy both files into `Home Page Demo/viewer/models/` (keep the names paired: `x.glb` +
`x.pieces.bin`) and add/point a `MODELS` entry in `Home Page Demo/viewer/index.html` at the `.glb`.

## Notes

- The original `rdp-600-web.glb` got its finishes transferred from reference GLBs of sibling models
  (`viewer/transfer_materials_to_obj.py`); this tool uses the MTL/name/size rules instead, so colours
  on MTL-less OBJs will be generic paint/steel until assigned in the viewer.
- `pipeline.js` is dependency-injected (meshoptimizer encoder/simplifier), so the same module runs in
  the Web Worker (CDN) and in Node for tests.
