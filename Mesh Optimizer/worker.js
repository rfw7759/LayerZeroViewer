// Runs the whole pipeline off the main thread. Loads the meshoptimizer codecs from the same CDN
// the viewers use, streams the OBJ out of the dropped File, and posts back the GLB + pieces.bin.
import { MeshoptEncoder } from 'https://cdn.jsdelivr.net/npm/meshoptimizer@1.3.0/meshopt_encoder.js';
import { MeshoptSimplifier } from 'https://cdn.jsdelivr.net/npm/meshoptimizer@1.3.0/meshopt_simplifier.js';
import { createObjParser, parseMtl, buildModel, buildGlb } from './pipeline.js';

const post = (type, data = {}, transfer = []) => postMessage({ type, ...data }, transfer);

onmessage = async (e) => {
  const { objFile, mtlText, opts } = e.data;
  try {
    const t0 = performance.now();

    // stream-parse the OBJ (may be hundreds of MB — never hold the whole text in memory)
    post('progress', { stage: `Parsing ${objFile.name}…`, frac: 0 });
    const parser = createObjParser({ name: objFile.name.replace(/\.obj$/i, ''), split: opts.split });
    const reader = objFile.stream().getReader();
    const decoder = new TextDecoder();
    let read = 0, lastPost = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
      read += value.byteLength;
      if (read - lastPost > 8e6) {
        lastPost = read;
        post('progress', { stage: `Parsing ${objFile.name}…`, frac: read / objFile.size });
      }
    }
    parser.push(decoder.decode());
    const parsed = parser.end();
    const tris = parsed.objects.reduce((s, o) => s + o.blocks.reduce((t, b) => t + b.v.n / 3, 0), 0);
    post('log', { text: `Parsed ${(parsed.pos.n / 3).toLocaleString()} verts, ${tris.toLocaleString()} tris in ${parsed.objects.length} object(s) (${((performance.now() - t0) / 1000).toFixed(1)}s)` });
    if (!parsed.objects.length) throw new Error('No faces found in the OBJ.');

    const mtl = mtlText ? parseMtl(mtlText) : null;
    post('log', { text: mtl && mtl.size ? `MTL: ${mtl.size} materials — using name rules + Kd colours` : 'No MTL — finishes from piece size rules (paint / steel)' });

    const model = await buildModel(parsed, mtl, opts, (stage, frac) => post('progress', { stage, frac }));
    post('log', { text: `${model.pieceCount.toLocaleString()} pieces · model ${model.stats.size.map((s) => s.toFixed(3)).join(' × ')} m` });
    for (const m of model.stats.meshes) post('log', { text: `  mesh ${m.name}: ${m.verts.toLocaleString()} verts, ${m.tris.toLocaleString()} tris` });
    if (model.stats.unknownMaterials) post('log', { text: `  materials missing from MTL: ${model.stats.unknownMaterials.join(', ')}` });

    const { glb, outStats } = await buildGlb(model, opts, { encoder: MeshoptEncoder, simplifier: MeshoptSimplifier },
      (stage, frac) => post('progress', { stage, frac }));
    const outTris = outStats.reduce((s, m) => s + m.tris, 0), outVerts = outStats.reduce((s, m) => s + m.verts, 0);
    post('log', { text: `Optimized: ${outVerts.toLocaleString()} verts, ${outTris.toLocaleString()} tris · GLB ${(glb.byteLength / 1e6).toFixed(2)} MB + pieces.bin ${(model.piecesBin.byteLength / 1e3).toFixed(1)} KB (${((performance.now() - t0) / 1000).toFixed(1)}s total)` });

    post('done', {
      glb, piecesBin: model.piecesBin,
      stats: { inVerts: model.stats.inVerts, inTris: model.stats.inTris, outVerts, outTris, pieces: model.pieceCount, inBytes: objFile.size, outBytes: glb.byteLength },
    }, [glb, model.piecesBin]);
  } catch (err) {
    console.error(err);
    post('error', { message: err.message || String(err) });
  }
};
