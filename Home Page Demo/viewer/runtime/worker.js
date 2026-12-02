// Runs the whole pipeline off the main thread: streams OBJ, converts FBX, or repacks GLB.
// After an OBJ run the simplified geometry stays cached, so `repack` messages (recompute normals,
// switch format) return in seconds without re-parsing or re-decimating.
import { MeshoptEncoder } from './vendor/meshopt_encoder.js';
import { MeshoptSimplifier } from './vendor/meshopt_simplifier.js';
import { createObjParser, parseMtl, buildModel, simplifyMeshes, packGlb, parseGlb, repackGlb } from './pipeline.js';
import { createGroupPalette, applyPalette } from './group-materials.js';

const post = (type, data = {}, transfer = []) => postMessage({ type, ...data }, transfer);
const codecs = { encoder: MeshoptEncoder, simplifier: MeshoptSimplifier };
const MB = (n) => (n / 1e6).toFixed(2) + ' MB';
const progress = (stage, frac) => post('progress', { stage, frac });

let state = null; // { simplified, piecesBin, baseStats } from the last OBJ run

async function run({ kind, file, textureFiles = [], mtlText, opts, inBytes }) {
  const t0 = performance.now();
  state = null;
  const isFbx = kind === 'fbx';

  if (kind === 'fbx') {
    const { importFbx } = await import('./fbx-import.js');
    file = await importFbx(file, (text) => post('log', { text }), progress);
    kind = 'glb';
  }
  if (kind === 'glb') {
    post('progress', { stage: `Reading ${file.name}…`, frac: 0 });
    const doc = parseGlb(await file.arrayBuffer());
    const palette = isFbx ? createGroupPalette(doc.json, opts.materialLibrary || null) : [];
    if (palette.length) {
      applyPalette(doc.json, palette);
      post('log', { text: `Applied ${palette.length} library materials to deepest mesh groups; unmatched groups use Default.` });
    }
    const inTris = (doc.json.meshes || []).reduce((s, m) => s + m.primitives.reduce((t, p) =>
      t + (p.indices !== undefined ? doc.json.accessors[p.indices].count / 3 : (doc.json.accessors[p.attributes.POSITION]?.count || 0) / 3), 0), 0);
    const inVerts = (doc.json.meshes || []).reduce((s, m) => s + m.primitives.reduce((t, p) =>
      t + (doc.json.accessors[p.attributes.POSITION]?.count || 0), 0), 0);
    post('log', { text: `GLB: ${(doc.json.meshes || []).length} meshes, ${inVerts.toLocaleString()} verts, ${Math.round(inTris).toLocaleString()} tris, ${(doc.json.materials || []).length} materials, ${(doc.json.animations || []).length} animations` });

    const { glb, outStats, info } = await repackGlb(doc, { ...opts, compactGeometry: isFbx }, codecs, progress);
    if (info.mergedMaterials) post('log', { text: `Merged ${info.mergedMaterials.toLocaleString()} duplicate materials; ${info.materials.length.toLocaleString()} unique materials remain.` });
    post('log', { text: `Optimized: ${outStats.verts.toLocaleString()} verts, ${Math.round(outStats.tris).toLocaleString()} tris · GLB ${MB(glb.byteLength)} (${((performance.now() - t0) / 1000).toFixed(1)}s total)` });
    post('done', {
      glb, piecesBin: null, canRepack: false, palette,
      info: { materials: info.materials, animations: info.animations },
      stats: { inVerts, inTris: Math.round(inTris), outVerts: outStats.verts, outTris: Math.round(outStats.tris), pieces: null, inBytes: inBytes ?? file.size, outBytes: glb.byteLength },
    }, [glb]);
    return;
  }

  // ---- OBJ path ----
  post('progress', { stage: `Parsing ${file.name}…`, frac: 0 });
  const parser = createObjParser({ name: file.name.replace(/\.obj$/i, ''), split: opts.split });
  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let read = 0, lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.push(decoder.decode(value, { stream: true }));
    read += value.byteLength;
    if (read - lastPost > 8e6) {
      lastPost = read;
      post('progress', { stage: `Parsing ${file.name}…`, frac: read / file.size });
    }
  }
  parser.push(decoder.decode());
  const parsed = parser.end();
  const inTris = parsed.objects.reduce((s, o) => s + o.blocks.reduce((t, b) => t + b.v.n / 3, 0), 0);
  post('log', { text: `Parsed ${(parsed.pos.n / 3).toLocaleString()} verts, ${inTris.toLocaleString()} tris in ${parsed.objects.length} object(s) (${((performance.now() - t0) / 1000).toFixed(1)}s)` });
  if (!parsed.objects.length) throw new Error('No faces found in the OBJ.');

  const mtl = mtlText ? parseMtl(mtlText) : null;
  post('log', { text: mtl && mtl.size ? `MTL: ${mtl.size} materials — using name rules + Kd colours` : 'No MTL — finishes from piece size rules (paint / steel)' });

  const model = await buildModel(parsed, mtl, opts, progress);
  post('log', { text: `${model.pieceCount.toLocaleString()} pieces · model ${model.stats.size.map((s) => s.toFixed(3)).join(' × ')} m` });
  for (const m of model.stats.meshes) post('log', { text: `  mesh ${m.name}: ${m.verts.toLocaleString()} verts, ${m.tris.toLocaleString()} tris` });
  if (model.stats.unknownMaterials) post('log', { text: `  materials missing from MTL: ${model.stats.unknownMaterials.join(', ')}` });

  const best = { res: null };
  const simplified = await simplifyMeshes(model, opts, codecs, progress);
  best.res = await packGlb(simplified, opts, codecs, progress);
  best.res.simplified = simplified;
  const { glb, outStats } = best.res;
  const outTris = outStats.reduce((s, m) => s + m.tris, 0), outVerts = outStats.reduce((s, m) => s + m.verts, 0);
  const piecesBin = opts.portable ? null : model.piecesBin;
  state = {
    simplified: best.res.simplified, piecesBin: model.piecesBin,
    baseStats: { inVerts: model.stats.inVerts, inTris: model.stats.inTris, pieces: model.pieceCount, inBytes: file.size },
    info: { materials: model.stats.materials, animations: [] },
  };
  post('log', { text: `Optimized: ${outVerts.toLocaleString()} verts, ${outTris.toLocaleString()} tris · GLB ${MB(glb.byteLength)}${piecesBin ? ` + pieces.bin ${(piecesBin.byteLength / 1e3).toFixed(1)} KB` : ''} (${((performance.now() - t0) / 1000).toFixed(1)}s total)` });

  post('done', {
    glb, piecesBin, canRepack: true,
    info: state.info,
    stats: { ...state.baseStats, outVerts, outTris, outBytes: glb.byteLength },
  }, [glb]);
}

// re-pack the cached simplified geometry with new normal / format settings (no re-decimation)
async function repack({ opts }) {
  if (!state) throw new Error('Nothing to repack — run Optimize first.');
  const t0 = performance.now();
  const { glb, outStats } = await packGlb(state.simplified, opts, codecs, progress);
  const outTris = outStats.reduce((s, m) => s + m.tris, 0), outVerts = outStats.reduce((s, m) => s + m.verts, 0);
  const piecesBin = opts.portable ? null : state.piecesBin;
  post('log', { text: `Repacked (${{ keep: 'source normals', seams: 'seam normals' }[opts.normalMode] || `soften ${opts.normalAngle}°`}, ${opts.portable ? 'standard' : 'viewer'}): ${outVerts.toLocaleString()} verts · GLB ${MB(glb.byteLength)} (${((performance.now() - t0) / 1000).toFixed(1)}s)` });
  post('done', {
    glb, piecesBin, canRepack: true,
    info: state.info,
    stats: { ...state.baseStats, outVerts, outTris, outBytes: glb.byteLength },
  }, [glb]);
}

onmessage = async (e) => {
  try {
    if (e.data.cmd === 'repack') await repack(e.data);
    else await run(e.data);
  } catch (err) {
    console.error(err);
    post('error', { message: err.message || String(err) });
  }
};
