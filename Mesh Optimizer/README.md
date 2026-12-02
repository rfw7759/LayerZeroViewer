# Mesh Optimizer

Browser tool that turns a (huge) CAD OBJ into the compact, viewer-ready GLB format used by the
Home Page Demo — the same pipeline that produced `rdp-600-web.glb` (613 MB OBJ → ~5 MB GLB).
It can also import `.fbx` or repack an existing `.glb`, retaining supported animations, skins and
scene hierarchy. GLB keeps its materials; FBX uses custom group materials instead.

**Run:** serve the repo over HTTP (e.g. `npx http-server` at the repo root) and open
`Mesh Optimizer/index.html`, or build the standalone exe (see below). Drop an `.obj` (plus `.mtl`)
or a `.glb` or `.fbx`, pick an output format, click **Optimize**, then download. After each run the panel
lists the material names and animation names/durations found in the model.

**Load / Export** uses two independent ZIPs:

- **Model / animations:** `settings.json`, the unchanged-geometry GLB and optional pieces
  sidecar. Includes materials, global roughness controls/opt-outs, original model identity,
  current staging/hidden parts, saved animation views and their optional camera shots.
  Loading this ZIP keeps the current lighting, scene assets, looks and default camera.
- **Scene / lighting:** `settings.json`, successfully applied HDR, psych FBX and breakup
  texture. Includes lighting, shadows, AO/DOF/AA, backdrop/gradient controls, scene looks and
  default camera/clipping. Loading it keeps the model, materials and animation/views.
  This ZIP can be exported or loaded without a model.

Load either first; replace either later. Drop onto the corresponding Load box or use its
button. No extraction or optimization is needed. Imported views replace only that model's
in-memory views, retaining other products. Exports capture unsaved edits; imports do not
write settings beside the executable. Save buttons still save explicitly.
Older combined project ZIPs work in both Load boxes, importing only the selected scope.
Bare GLBs (including meshopt compression) still load geometry/materials directly, not views.
Tagged Mesh Optimizer materials populate controls; ordinary GLB materials remain intact.
Only validated referenced files are read; archive scripts are never executed.
Limits: 1 MB settings and 512 MB referenced data unpacked per ZIP.
The version-1 formats are `layerzero-model` and `layerzero-scene`; split ZIPs contain data
only, not a viewer launcher. Animation view cameras belong to the model, while scene looks
and their cameras belong to the scene.

**Home Page Demo:** serve it over HTTP and open **3D viewer > ZIP loader** at the bottom right.
Choose both ZIPs with **All modules (shared defaults)** selected, then Apply. The hero,
STS, PDU and RPP all use the new model/scene pair. Afterwards select a product override and
choose just its model ZIP or scene ZIP to change that part independently. Empty file inputs
keep existing assignments. Overrides inherit each unset part from All modules.
Clear a product's assignments to return to shared defaults. Clear All modules to remove
shared assignments (product overrides remain). A complete pair is needed to activate a
module; until then the existing configured/legacy viewer remains.

ZIPs are stored in IndexedDB for this browser and exact website origin, not published to
other visitors. Keep the same host/port to retain assignments; clearing site data removes
them. Apply reloads the page. Errors, including storage/quota errors, appear in the loader.
Saved model views generate the product buttons; no views hides the menu. Products begin on
their first saved view (its camera takes precedence); the hero uses the scene's default
camera and current model pose. The editor has no hero scroll-camera timeline to export.

**3D viewer > Settings** controls global AA, SSAO and DOF for all current and lazy-loaded
viewers, including the original demo viewers. Overrides start enabled: **MSAA 4x, SSAO on,
DOF off**. Changes apply immediately and are remembered separately from ZIP assignments
in this browser. Disable the master override to restore each scene's own settings
(the original viewer returns to native browser MSAA). Reset restores the global defaults.
Only AA, AO and DOF settings are overridden: other lighting, materials, cameras and
ZIP contents are unchanged. Unsupported MSAA levels explicitly fall
back to FXAA; actual per-viewer results and errors appear in Settings. Original blueprint
views keep their existing line-art renderer; SSAO and DOF apply to their shaded views.

The Settings panel now includes the full effect parameters: AO strength, radius, bias,
depth distance, resolution, maximum-distance limit/falloff and backdrop-floor masking;
DOF auto/manual focus, focus distance/range, strength and maximum blur. These effect
parameters are global while overrides are enabled; disabling overrides restores the
original scene values. Existing checkbox-only browser preferences are upgraded automatically.

**Home Page rendering:** only one visible viewer renders at a time. Scrolling selects the
viewer nearest the viewport center; interacting with a model or its view buttons activates it.
Other viewers retain their last image and pause automatic view cycling. When all models are
off-screen or the page is hidden, none render. Handoffs wait for the previous viewer to
acknowledge stopping. Models stay loaded for quick resumption; GPU memory is not shared.
This applies to both original viewers and ZIP projects without changing their saved settings.

**GLB saved views:** the optimized GLB download and the GLB inside a model ZIP embed
the current model's named animation views, hidden parts and saved cameras in glTF asset
extras. Reopening that GLB through Load restores them even if the file was renamed.
Update/Save must succeed; exports wait for an in-progress view save and report save
failures rather than exporting stale views. Geometry, native glTF animation clips and the
binary chunk are unchanged. Use **Export > Download model / animations ZIP** to resave
without running optimization again. Older plain GLBs without this metadata still use
the existing filename-based local saved views.

The demo uses a trusted installed copy of the editor renderer under `viewer/runtime`,
never scripts from an uploaded ZIP. Synchronize after source edits with
`node ".\Home Page Demo\viewer\sync-runtime.cjs"` from the repository root; the executable
build also runs this step. Deploy `viewer/runtime` with the demo, including its vendored
modules. The runtime shares shadows, AO, DOF, gradients and materials with the editor.
Older extracted projects configured through `viewer/projects.json` use this same installed
runtime so global settings work without re-exporting them. They still work when a
module has no complete browser ZIP override; `null` retains its original viewer.

FBX is converted in the browser to a standard GLB before optimization. Its incoming materials,
textures and vertex colors are intentionally ignored. The outliner shows the resulting groups and
meshes; use the arrows to collapse or expand groups and click a name to hide or show that branch.
Top-level groups start expanded; deeper branches load when opened, without a row limit that could
hide later sibling groups on large products. Newly opened rows reflect saved visibility.
FBX features not supported by the Three.js FBX loader or glTF exporter may not survive conversion.
Test your own file, especially animations, skinning and morph targets.
FBX parsing and conversion run in a background worker; large models may take several minutes
and require substantial memory. Use **Cancel** to stop a run.

**Compact FBX output** removes unused UVs/tangents and importer bookkeeping (source textures are
already ignored), packs static mesh positions on a 12-bit local grid, and encodes normals as
8-bit octahedral vectors. Quantization adds small position/normal rounding errors. Dequantization
child nodes keep original group transforms, hierarchy and transform-animation targets intact;
skinned and morph-target geometry is excluded from this quantization. Identical encoded streams
and accessors are shared. GLB input retains its existing packing behavior.
Static FBX decimation includes source normals in the simplifier's error metric to better
protect shading transitions instead of considering positions alone. It does not bake normals
or eliminate every shading/topology artifact; inspect bevels and small curved details.

Selecting FBX starts with 5% triangles and a 3 mm simplifier error budget; OBJ/GLB start with
10% and 1 mm. These are adjustable, not file-size guarantees. The cabinet test produced
approximately 4.84 MB and 710K triangles with the FBX defaults. Inspect small details after
simplification; the error budget is not a hard maximum displacement.

**Preview lighting** uses the supplied `assets/light.hdr`, filtered with PMREM for image-based
lighting, and ACES filmic tone mapping at exposure 1. The background stays dark. The HDR is
packaged with the app for offline use, not embedded in exported GLBs; other viewers need their
own lighting. HDR load failures appear in the lighting status and log.

The **Lighting** tab provides vertical-axis HDR rotation, exposure, and optional SSAO with
strength, radius, bias, distance cutoff and half/full-resolution controls. SSAO starts off;
half resolution reduces GPU cost without lowering the beauty-render resolution. Radius,
bias and cutoff scale with the model's bounding-sphere radius. Glass does not occlude the
SSAO depth pass; wireframe and baked shader-only exploded views suspend SSAO. Standard imported
models use real preview transforms, retaining SSAO and shadows while staged. Reset lighting restores the
defaults. These preview-only settings preserve the camera and palette and do not alter
the downloaded GLB or its size. ACES remains enabled with and without SSAO.
**Limit AO to model vicinity** adds a receiver-distance limit, separate from the sample-depth
cutoff. Maximum distance is measured from the nearest point of the staged model's world-space
bounding box, in model radii, not from the camera. **Falloff** is the percentage of that range
over which AO fades smoothly to zero; 0 makes a hard cutoff. Model surfaces inside the bounds
retain their AO, while distant floor/background loses it.
**Psych floor only** applies AO to the upward-facing backdrop floor, fades it along the curve
and excludes upright walls. It does not remove AO from vertical model surfaces. Both masks apply
after the AO blur so blur cannot smear AO back onto excluded walls. They follow camera moves,
backdrop transforms/reloads and preview staging. Existing lighting files keep these options off
until enabled; all controls persist with Save lighting.
Anti-aliasing offers Off, FXAA, and supported 2x/4x/8x MSAA levels, whether SSAO is on or off.
The default is 4x MSAA, or FXAA when this GPU cannot multisample the render target.
Unsupported levels are disabled. FXAA runs after ACES/sRGB conversion; higher MSAA levels
use more GPU memory. Reset lighting also restores the default anti-aliasing mode.
**Depth of field** in Lighting optionally blurs objects in front of or behind the focus plane.
Focus follows the orbit target by default; disable **Focus on orbit target** for manual distance.
Manual focus distance and the in-focus range on either side of the focus plane are in model radii.
Blur strength and maximum blur in display pixels control the effect independently.
DOF starts off, runs before ACES/output conversion and works with SSAO and all AA modes.
Transparent/transmissive meshes use the opaque depth behind them rather than defining a focus plane.
It is a screen-space approximation, so depth boundaries can show blur bleed rather than physically
accurate optical bokeh. Wireframe and baked shader-only explode suspend DOF; real transform staging
keeps it active. Changing these preview controls does not move the camera or change exports.
**Save lighting** writes HDR rotation, exposure, SSAO, DOF and anti-aliasing settings to
`desktop/lighting.json` (beside the executable), and reloads them on startup. If a saved MSAA
level is unsupported on the current GPU, the app visibly falls back to FXAA.

**Key light & soft shadows** reuses the original viewer's blocker-search shadow shader:
ground/backdrop shadows are crisp close to contact, with a wider penumbra and optional fade farther
from their caster. The additional directional light has independent enable, intensity, color,
azimuth and elevation controls (azimuth 0 is +Z). HDR lighting and its rotation remain independent.
Ground strength, softness, distance fade, fade distance in model radii, contact blur as a percentage
of radius, 1024/2048/4096 resolution, depth bias and normal bias are adjustable in Lighting.
The shadow camera fits the model's light-space footprint, not the whole backdrop, to retain detail.
Raise resolution before increasing bias; excessive negative depth bias or normal bias can detach
shadows from the model. The backdrop uses a separate soft-shadow layer; the model receives standard
PCF self-shadows. Hiding the backdrop enables a shadow-only floor at the model's base.
All model meshes cast and receive shadows, including transparent/transmissive materials.
Shadow maps render both sides of model surfaces so thin/open door panels can shadow other
meshes without changing their visible material sidedness. Keep depth bias close to zero:
large positive values can erase nearby shadows or cause self-shadowing artifacts.
Material opacity controls shadow coverage using stable alpha-hashed depth maps: opacity 1
casts full shadows, intermediate values cast lighter, dithered shadows, and 0 casts none.
Opacity textures and alpha cutouts also affect the depth map. This is an approximation,
not physically transmitted/colored glass shadows; transmission alone does not reduce shadow opacity.
Wireframe and baked shader-only exploded views suspend
shadows. Static maps update on lighting, model, visibility, finish or backdrop changes; animated
models update each frame. **Save lighting** includes all these controls, and older saved lighting
files gain the new light/shadow defaults without losing HDR/AA/SSAO values. Everything is preview-only:
no light, shadow floor or backdrop is added to the downloaded GLB.

The **Scene** tab loads the supplied `assets/psych.fbx` as a preview-only cyclorama. Its original
FBX transforms and units are retained, without fitting it to the model. Position/rotation offsets
and independent XYZ scales let you place it yourself. The expanded **Backdrop rotation** section
provides X/Y/Z sliders in degrees; these are saved with each scene look. Reset scene restores the original placement.
It is not part of model bounds/framing, the outliner, model materials, wireframe, or exported GLBs.
With **Auto clipping** enabled, the far plane expands as needed to show the backdrop without moving the camera.
**Camera** controls in Scene expose field of view, position XYZ, orbit-target XYZ and near/far planes.
Disable Auto clipping to edit the planes; manual values remain fixed during imports, orbiting,
framing and backdrop updates. Near must be positive and Far must exceed Near. Orbiting
and zooming update these values too. Model imports and normal repacks now keep the current shot,
including FOV; use **Frame model** to fit an imported model explicitly. It preserves view direction
and accounts for FOV and viewport aspect. Automatic near/far clipping adapts without moving the camera.
Newly saved scene looks include the current camera shot and restore it on load/startup; older
looks without camera data leave the current shot alone. Reset scene also resets the camera.

The **Animation** tab stages imported models without changing their exported geometry or animations:
- **Exploded view:** amount and all/horizontal/vertical/X/Z directions. Includes mesh parts in
  every model branch, not just `Panels`; no product-specific group names are required.
- **Doors:** direct children of a group named `Panels` use their existing local hinge pivots.
  Each panel has an opening angle, hinge axis and reverse swing, plus Open all/Close all.
- **Breakdown:** front/back, side/side, lift, line-up, spacing, tucked wings, fan and core turn.
- **Section cut:** removes whole mesh pieces by their original bounding boxes, matching the original
  viewer. Choose axis, position, kept side and center/any/fully-past tests; it is not a capped surface slice.
- **Saved views:** named poses, door settings and manually hidden branches per imported filename.
  Camera/lens/clipping settings are included by default; loading a camera-bearing view
  keeps camera capture enabled for Update. Explicitly uncheck **Include camera when saving /
  updating** for a pose-only save (the save status reports that the camera was excluded).
  Save/Update wait until a preview transition finishes, so an in-progress door/pose animation
  cannot accidentally be saved halfway through. Load transitions
  smoothly between poses and orbits between camera shots; views without cameras return from
  a saved close-up to the prior shot. Update/Delete edit the saved list.

Views persist in `desktop/animation-views.json` beside the executable, independently of look/material
settings. Reoptimizing the same filename retains its views; changing its hierarchy may invalidate
saved node paths, which is reported when loading. Imported clips pause during active staging and
resume when assembled. Assembled resets staging and hidden parts; Show all parts clears manual
hiding but leaves section cuts active. These controls do not modify downloaded GLB bytes.

The backdrop uses a physical diffuse-gradient shader with three editable colors and an adjustable
middle stop. Choose linear, radial or conic gradients, XY/XZ/YZ projection or original UVs, angle,
center, size, aspect, offset, falloff, smoothness, reversal, and clamped/repeating/mirrored edges.
Projected coordinates cover the original backdrop bounds and stay attached when it is transformed.
Diffuse tint, roughness, metalness, clearcoat, HDR intensity and gradient emission control its finish.
ACES, HDR rotation and optional SSAO also affect the backdrop; emission helps create less lit looks.

**Gradient breakup** uses the supplied `assets/breakup.jpg` as non-color data, not a diffuse image.
Enable it in Scene to distort gradient transitions and/or create stepped bands. Original UVs and
the current gradient projection are selectable, with independent U/V tiling, offsets and rotation.
Higher UV scale repeats the image more. Texture contrast adjusts the grayscale variation;
breakup distance is the maximum positive/negative shift as a fraction of the gradient span
(`0.1` means 10%). Steps selects 2-64 tonal levels; stepped blend 0 gives smooth distortion,
1 gives full bands, and intermediate values blend the two. Edge softness rounds band transitions.
Distance 0 creates undistorted bands. Breakup controls save with each scene look; existing saved
looks load with breakup disabled and retain their appearance. The texture is not embedded in model exports.

**Update psych** in Scene reloads `assets/psych.fbx` without restarting. It replaces the backdrop
geometry and refreshes its gradient bounds and soft-shadow receivers, while retaining the camera,
gradient/material settings, visibility and transform offsets. Invalid or empty replacements report
an error and keep the previous backdrop. Backdrop geometry remains excluded from model exports.

**Update breakup texture** and **Update psych** in Scene and **Update HDR lighting** in Lighting reread the files
without restarting or changing the camera/material palette. Keep the filenames `breakup.jpg`
and `light.hdr` (or `psych.fbx` for the backdrop). With the executable in `desktop`, replacements can stay in `Mesh Optimizer/assets`.
For portable use, put them in an `assets` folder beside the executable; this folder takes priority
over the parent project's assets. If neither exists, the packaged originals are used. The loaded
source is shown in each texture's status. Node development uses `Mesh Optimizer/assets`.
Updates bypass browser caching and re-create the HDR's filtered environment. Replacing a texture
does not save or reset look controls. Decode/read failures are shown and logged, leaving the last
working texture/environment active. Named looks share the current breakup image rather than storing copies.

**Save as new look** creates a uniquely named scene preset, without replacing existing looks.
**Save changes** updates the look selected in the dropdown. **Load look** applies that saved look
and remembers the selection for the next launch. Each look includes gradient, backdrop finish,
visibility and transforms. Multiple looks and the last selected name are stored in
`desktop/scene-presets.json`, beside the executable. Unsaved edits are temporary. Lighting is
saved separately. Save/load errors are visible; failed/corrupt startup loads disable saving so
existing files are not accidentally replaced. Persistence requires the executable or
`node desktop/server.js`, not a generic static server. Rebuilding the executable preserves these files.

**Materials tab** is available before importing a model. Its initial library is PowerCoat, Steel,
Default, Black, White, Blue, Yellow, Red, Copper and Glass. Color, roughness, metalness, opacity,
transmission and clearcoat are editable. Add creates a named material; the trash button removes
one and reassigns its meshes to Default. Default is the required fallback and cannot be deleted.

**Global roughness breakup** in Materials uses the same non-color `breakup.jpg` texture as Scene
on all assigned library materials, including newly added ones and Glass. Enable it and adjust
**Blend**: 0 retains each material's base roughness, 1 uses the grayscale image as roughness.
**Texture scale** sets repeats per scene unit. World-space triplanar projection works without UVs,
including on compact CAD geometry; the pattern stays in world space when parts move.
Each material's **Use global roughness** checkbox starts checked, including in older libraries.
Uncheck it to keep that material's base roughness regardless of the global blend; other materials
continue using the global effect. This choice updates immediately and saves with the material library.
These controls are independent of gradient breakup and save with **Save all materials**, not
scene looks. Existing libraries load with roughness breakup off. **Update breakup texture** in
either tab replaces the one shared texture for both effects and retains it on load failure.
This effect is preview-only: it does not add textures, UVs or bytes to exported GLBs, or alter
source materials that have not been assigned a library material. The backdrop has separate controls.

Each material has one **Apply to Group name** rule. Matching is exact and case-sensitive, ignoring
repeated trailing numeric suffixes: `Blue`, `Blue_2` and `Blue_2_1` match `Blue`. **Apply material**
assigns that finish to meshes directly owned by the deepest matching groups, not to unrelated
subgroups. Applying a conflicting rule clears that group's rule on the other material.
PowerCoat initially matches the cabinet's `PowderCoated` group. Unmatched FBX groups use Default;
FBX source materials and textures remain ignored. Imported standard GLBs keep their source
assignments until explicitly reassigned. Website-viewer OBJ output does not support this assignment.
Edits and assignments update the preview and downloaded standard GLB without re-decimation,
changing camera position, or rewriting binary geometry.

**Save all materials** saves the library, edits, additions, deletions and group rules to
`desktop/materials.json` (beside the standalone executable). It loads automatically on startup,
regardless of the random server port. Saved deletions are retained rather than restoring the initial
list on every launch. Unsaved edits are temporary. This requires the standalone app or
`node desktop/server.js`; a generic static server cannot persist the library. Save/load and
invalid-library errors appear in the Materials status and log; corrupt files are not silently
overwritten. The JSON file is separate from the executable, so rebuilding the app preserves it.

GLB optimization merges identical material definitions, ignoring names and keeping the
first name. Texture references, surface settings, extensions and metadata must match; animated
materials stay independent. The log reports how many duplicates were removed.

Two output formats, one GLB each:

- **Standard GLB** (default) — baked colours become `COLOR_0`, meshes get named `Surface`/`Glass`
  materials; imports into Blender, engines, any glTF viewer.
- **Website viewer** — the LayerZero viewer format (`_EXPLODE`/`_PIECE`/`_BASECOLOR`/`_PBR`
  attributes) plus the `.pieces.bin` sidecar. Note Blender cannot import this one: its glTF importer
  mispairs multiple custom attributes of different sizes.

The website format is available for OBJ input only. FBX and GLB produce standard GLB only; they
do not get the website viewer's explode/piece attributes or sidecar.

**Optimize settings** (dropdown) — *Keep triangles* (% of source, default 10% like the production
files) and *Detail protection*: the absolute simplifier error in model units (displayed as mm for
metre-scale models). This is not a guaranteed maximum displacement. Plus edge preservation (meshopt
`LockBorder`/`PreserveFolds`), unit scale, and mesh splitting.

**Normals** (dropdown) defaults to *Recompute (keep seams)*: normal directions are rebuilt from the
decimated faces while the source smooth/hard splits are kept; where a face disagrees with the
vertex's smooth average by more than the soften angle (a big flat panel against its rolled edge),
that corner is hardened — this removes the gradient smears decimation leaves on large planes.
*Recompute with angle* is the Maya-style soften/harden that re-splits everything by crease angle.
*Keep from source* reuses the original directions. OBJ input only.

**Recompute normals** (second button) re-packs the decimated geometry cached from the last
Optimize with the current Normals / Output settings — seconds instead of a full run, for fast
lookdev (the 613 MB cabinet repacks in ~2 s vs a ~40 s full run). A wireframe toggle in the
results panel shows the output topology.

## What it does (mirrors `viewer/convert_assembly_to_glb.py` + the web pass)

1. **Streaming OBJ parse** — handles multi-hundred-MB files without loading them into memory at once.
2. **Piece detection** — union-find over triangle connectivity, then position welding within the same
   `g` group (KeyShot splits one part into many patches at hard edges / colour changes).
3. **Materials** — with an MTL: name rules (copper, powder coat, glass, steel…) + `Kd` colours, glass
   split into a separate `<name> (glass)` mesh, exterior sheet detection (paint flag). Without an MTL:
   size rules (long parts = painted frame, small parts = steel hardware).
4. **Baked vertex attributes** — `_EXPLODE` (piece centre − assembly centre), `_PIECE` (stable id),
   `_BASECOLOR` / `_PBR` (sRGB + metal/rough/paint bytes), int16 normals.
5. **Web pass** — meshopt simplification tuned iteratively to hit the target MB, position quantization
   to int16 (`KHR_mesh_quantization`, dequantize transform on each node), `EXT_meshopt_compression`
   (vertex codec v0 for the three.js r160 decoder the viewers use).
6. **`.pieces.bin` sidecar** — exact full-detail piece bounding boxes (6×float32) + owning mesh byte,
   so the viewer's measurements and breakdown stay true after decimation.

**FBX and GLB input** take a different path: after FBX conversion, the glTF document is preserved (named materials, textures,
animations, skins, node hierarchy) and only mesh geometry is decimated and meshopt-compressed in
place. Positions stay float32 there. Morph-target meshes
are compressed but not simplified. Already-compressed (meshopt/Draco) inputs are not supported.
Normal controls and the fast **Recompute normals** button currently apply only to OBJ; FBX and
GLB retain imported normals during simplification.

## Standalone exe

`desktop/build.ps1` builds `Mesh Optimizer.exe` (~85 MB) with Node's Single Executable Application
support: it embeds the whole app (dependencies are vendored in `vendor/`, so it works offline),
serves it on a random local port and opens your browser. Requires Node 20+ to build; the exe itself
has no dependencies. Note: don't commit the exe — rebuild it as needed.
Keep only this one executable. Close Mesh Optimizer before rebuilding; the build refuses
to replace a running instance. It stages the build in a temporary non-executable file,
replaces `Mesh Optimizer.exe` only after successful injection, and cleans temporary files.
Do not create or keep alternate/versioned executable copies.

## Using the output

Viewer-format runs: copy both files into `Home Page Demo/viewer/models/` (keep the names paired:
`x.glb` + `x.pieces.bin`) and add/point a `MODELS` entry in `Home Page Demo/viewer/index.html` at
the `.glb`. Standard-format runs produce a single portable `.glb`. Importing meshopt GLBs into
Blender requires a recent glTF add-on (4.2+).

## Notes

- The original `rdp-600-web.glb` got its finishes transferred from reference GLBs of sibling models
  (`viewer/transfer_materials_to_obj.py`); this tool uses the MTL/name/size rules instead, so colours
  on MTL-less OBJs will be generic paint/steel until assigned in the viewer.
- `pipeline.js` is dependency-injected (meshoptimizer encoder/simplifier), so the same module runs in
  the Web Worker (CDN) and in Node for tests.
