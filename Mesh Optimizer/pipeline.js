// Pipeline that turns a (huge) CAD OBJ into the compact viewer GLB used by the Home Page Demo.
// Mirrors viewer/convert_assembly_to_glb.py + transfer_materials_to_obj.py, then adds the web
// optimization pass (meshopt simplify -> KHR_mesh_quantization -> EXT_meshopt_compression) and
// writes the .pieces.bin sidecar with the exact full-detail piece boxes.
//
// Pure ES module with no DOM/network use: the meshoptimizer encoder + simplifier are injected,
// so the same code runs in a Web Worker (CDN modules) and in Node (npm module) for tests.

// ---------- growable typed arrays ----------
class Grow {
  constructor(Type, cap = 1 << 16) { this.T = Type; this.a = new Type(cap); this.n = 0; }
  ensure(extra) {
    if (this.n + extra <= this.a.length) return;
    let c = this.a.length * 2;
    while (c < this.n + extra) c *= 2;
    const b = new this.T(c); b.set(this.a.subarray(0, this.n)); this.a = b;
  }
  push(x) { this.ensure(1); this.a[this.n++] = x; }
  push3(x, y, z) { this.ensure(3); this.a[this.n++] = x; this.a[this.n++] = y; this.a[this.n++] = z; }
  trim() { return this.a.length === this.n ? this.a : this.a.slice(0, this.n); }
}

// ---------- OBJ / MTL parsing (streaming: feed text chunks of any size) ----------
export function createObjParser(opts = {}) {
  const split = opts.split || 'o'; // 'o': o starts a mesh, g only groups pieces · 'og': both split · 'none': single mesh
  const pos = new Grow(Float32Array), nor = new Grow(Float32Array);
  const objects = [];
  const mtllibs = [];
  let group = 'default', mtl = 'default', curObj = null, curBlock = null, rest = '';
  let missingNormals = false, name0 = opts.name || 'model';

  function object(name) {
    if (curObj && curObj.blocks.every((b) => b.v.n === 0)) { curObj.name = name; curBlock = null; return; }
    curObj = { name, blocks: [] };
    objects.push(curObj);
    curBlock = null;
  }

  function floats3(line, from, out) { // parse 3 whitespace-separated floats starting at `from`
    let i = from, got = 0;
    const len = line.length;
    while (i < len && got < 3) {
      while (i < len && line.charCodeAt(i) <= 32) i++;
      let j = i;
      while (j < len && line.charCodeAt(j) > 32) j++;
      if (j > i) { out[got++] = parseFloat(line.slice(i, j)); i = j; }
    }
    return got === 3;
  }
  const f3 = [0, 0, 0];

  function face(line) {
    if (!curObj) object(name0);
    if (!curBlock) { curBlock = { group, mtl, v: new Grow(Uint32Array), n: new Grow(Int32Array) }; curObj.blocks.push(curBlock); }
    const vi = [], ni = [];
    let i = 1;
    const len = line.length, nv = pos.n / 3, nn = nor.n / 3;
    while (i < len) {
      while (i < len && line.charCodeAt(i) <= 32) i++;
      if (i >= len) break;
      let j = i;
      while (j < len && line.charCodeAt(j) > 32) j++;
      const tok = line.slice(i, j); i = j;
      const s1 = tok.indexOf('/');
      let v, n = -1;
      if (s1 < 0) v = parseInt(tok, 10);
      else {
        v = parseInt(tok.slice(0, s1), 10);
        const s2 = tok.indexOf('/', s1 + 1);
        if (s2 >= 0 && s2 + 1 < tok.length) n = parseInt(tok.slice(s2 + 1), 10);
      }
      if (!Number.isFinite(v)) continue;
      vi.push(v > 0 ? v - 1 : nv + v);
      if (n === -1) { ni.push(-1); missingNormals = true; }
      else ni.push(n > 0 ? n - 1 : nn + n);
    }
    const bv = curBlock.v, bn = curBlock.n;
    for (let k = 1; k < vi.length - 1; k++) {
      bv.push3(vi[0], vi[k], vi[k + 1]);
      bn.push3(ni[0], ni[k], ni[k + 1]);
    }
  }

  function handle(line) {
    const c0 = line.charCodeAt(0), c1 = line.charCodeAt(1);
    if (c0 === 118 /* v */) {
      if (c1 === 32) { if (floats3(line, 2, f3)) pos.push3(f3[0], f3[1], f3[2]); }
      else if (c1 === 110 /* n */) { if (floats3(line, 3, f3)) nor.push3(f3[0], f3[1], f3[2]); }
    } else if (c0 === 102 /* f */ && c1 === 32) face(line);
    else if (c0 === 111 /* o */ && c1 === 32) {
      const name = line.slice(2).trim() || 'object';
      group = name; curBlock = null;
      if (split !== 'none') object(name);
    } else if (c0 === 103 /* g */ && c1 === 32) {
      group = line.slice(2).trim() || 'group';
      curBlock = null;
      if (split === 'og') object(group);
    } else if (line.startsWith('usemtl ')) { mtl = line.slice(7).trim() || 'default'; curBlock = null; }
    else if (line.startsWith('mtllib ')) mtllibs.push(line.slice(7).trim());
  }

  return {
    push(text) {
      text = rest + text;
      let start = 0;
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', start)) {
        let end = i;
        if (end > start && text.charCodeAt(end - 1) === 13) end--;
        if (end > start) handle(text.slice(start, end));
        start = i + 1;
      }
      rest = text.slice(start);
    },
    end() {
      if (rest.trim()) handle(rest.trim());
      rest = '';
      for (const o of objects) o.blocks = o.blocks.filter((b) => b.v.n > 0);
      return { pos, nor, objects: objects.filter((o) => o.blocks.length), mtllibs, missingNormals };
    },
  };
}

export function parseMtl(text) {
  const out = new Map();
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('newmtl ')) cur = line.slice(7).trim();
    else if (line.startsWith('Kd ') && cur) {
      const p = line.split(/\s+/);
      out.set(cur, [+p[1], +p[2], +p[3]]);
    }
  }
  return out;
}

// ---------- material rules (ported from convert_assembly_to_glb.py) ----------
const RULES = [
  [/glass|\(clear\)|polycarb|lexan/, 0.0, 0.08, 'glass'],
  [/lcd/, 0.0, 0.15, ''],
  [/powder|powercoat/, 0.0, 0.55, 'paint'],
  [/rubber/, 0.0, 0.85, ''],
  [/thread/, 0.9, 0.45, 'thread'],
  [/copper/, 1.0, 0.32, 'copper'],
  [/brass/, 1.0, 0.35, ''],
  [/bronze/, 1.0, 0.4, ''],
  [/silver/, 1.0, 0.3, ''],
  [/alumin/, 0.9, 0.42, ''],
  [/galvan/, 0.85, 0.5, ''],
  [/steel|hardware|lug_screw/, 0.9, 0.4, ''],
  [/glastic/, 0.0, 0.6, 'glastic'],
  [/plastic|\(dull\)|bezel|label|handle/, 0.0, 0.55, ''],
];
const COLOR_FIX = { thread: [0.62, 0.62, 0.64], glastic: [0.76, 0.64, 0.42] };
const NAME_COLORS = [
  [/black|oxide/, [0.06, 0.06, 0.06]], [/dark_gr[ae]y/, [0.25, 0.25, 0.26]], [/white|pearl/, [0.88, 0.88, 0.87]],
  [/blue/, [0.06, 0.2, 0.7]], [/red/, [0.7, 0.08, 0.08]], [/green/, [0.1, 0.55, 0.15]], [/yellow/, [0.85, 0.7, 0.1]],
  [/orange/, [0.9, 0.4, 0.05]], [/abb/, [0.82, 0.82, 0.8]],
];
// size-rule fallback when there is no MTL (from transfer_materials_to_obj.py): [sRGB bytes], [metal, rough, paint]
const PAINT = [[31, 31, 31], [0, 140, 255]];
const STEEL = [[158, 158, 163], [230, 102, 0]];

function classify(name) {
  const low = name.toLowerCase();
  for (const [pat, metal, rough, kind] of RULES) if (pat.test(low)) return [metal, rough, kind];
  return [0.0, 0.5, ''];
}
function baseColor(mtl, kind, kd) {
  if (COLOR_FIX[kind]) return COLOR_FIX[kind];
  if (kind === 'copper' && kd[0] <= kd[2]) return [0.78, 0.53, 0.42];
  if (kd.every((c) => Math.abs(c - 0.7) < 1e-3)) {
    const low = mtl.toLowerCase();
    for (const [pat, col] of NAME_COLORS) if (pat.test(low)) return col;
  }
  return kd;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------- model build: pieces, materials, full-detail vertex streams, pieces.bin ----------
export async function buildModel(parsed, mtlMap, opts = {}, progress = () => {}) {
  const scale = opts.scale || 1;
  const P = parsed.pos.trim(), N0 = parsed.nor.trim();
  const objects = parsed.objects;
  const stats = { inVerts: P.length / 3, inTris: 0, meshes: [] };
  for (const o of objects) for (const b of o.blocks) stats.inTris += b.v.n / 3;

  // smooth normals for faces without vn (area-weighted over every triangle that uses the position)
  let SN = null;
  if (parsed.missingNormals) {
    progress('Computing normals…', 0);
    SN = new Float32Array(P.length);
    for (const o of objects) for (const b of o.blocks) {
      const tv = b.v.a, tn = b.n.a, len = b.v.n;
      for (let t = 0; t < len; t += 3) {
        if (tn[t] >= 0) continue;
        const a = tv[t] * 3, c = tv[t + 1] * 3, d = tv[t + 2] * 3;
        const ux = P[c] - P[a], uy = P[c + 1] - P[a + 1], uz = P[c + 2] - P[a + 2];
        const vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // ×2·area
        for (const vtx of [a, c, d]) { SN[vtx] += nx; SN[vtx + 1] += ny; SN[vtx + 2] += nz; }
      }
    }
    for (let i = 0; i < SN.length; i += 3) {
      const l = Math.hypot(SN[i], SN[i + 1], SN[i + 2]) || 1;
      SN[i] /= l; SN[i + 1] /= l; SN[i + 2] /= l;
    }
  }

  // whole-assembly bounds -> centred on x/z, sitting on y = 0 (convert_assembly_to_glb.py)
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    const c = P[i + k];
    if (c < lo[k]) lo[k] = c;
    if (c > hi[k]) hi[k] = c;
  }
  const shift = [-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2];
  const maxDim = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const margin = 0.035 * maxDim;
  const height = (hi[1] - lo[1]) * scale;

  // pieces: union by triangle connectivity, then by identical position within the same group name
  // (KeyShot splits vertices at hard edges and between colours)
  let pieceOffset = 0;
  const records = []; // per object: { roots, pid: Map(root -> global id), boxes: Map(root -> [6]), vlo }
  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi];
    progress(`Finding pieces in “${obj.name}”…`, oi / objects.length);
    await tick();
    let vlo = Infinity, vhi = -Infinity;
    for (const b of obj.blocks) {
      const tv = b.v.a, len = b.v.n;
      for (let t = 0; t < len; t++) { const v = tv[t]; if (v < vlo) vlo = v; if (v > vhi) vhi = v; }
    }
    const n = vhi - vlo + 1;
    const par = new Int32Array(n);
    for (let i = 0; i < n; i++) par[i] = i;
    const find = (x) => {
      let r = x;
      while (par[r] !== r) r = par[r];
      while (par[x] !== r) { const nx = par[x]; par[x] = r; x = nx; }
      return r;
    };
    const used = new Uint8Array(n);
    for (const b of obj.blocks) {
      const tv = b.v.a, len = b.v.n;
      for (let t = 0; t < len; t += 3) {
        const a = find(tv[t] - vlo);
        for (let c = 1; c < 3; c++) { const r = find(tv[t + c] - vlo); if (r !== a) par[r] = a; }
      }
      for (let t = 0; t < len; t++) used[tv[t] - vlo] = 1;
    }
    const weld = new Map();
    for (const b of obj.blocks) {
      const tv = b.v.a, len = b.v.n, g = b.group;
      const seen = new Set();
      for (let t = 0; t < len; t++) {
        const v = tv[t];
        if (seen.has(v)) continue;
        seen.add(v);
        const key = g + '\u0001' + Math.round(P[3 * v] * 1e4) + '\u0001' + Math.round(P[3 * v + 1] * 1e4) + '\u0001' + Math.round(P[3 * v + 2] * 1e4);
        const other = weld.get(key);
        if (other === undefined) weld.set(key, v);
        else { const ra = find(other - vlo), rb = find(v - vlo); if (ra !== rb) par[rb] = ra; }
      }
    }
    const roots = new Int32Array(n);
    for (let v = 0; v < n; v++) roots[v] = find(v);
    const pid = new Map(), boxes = new Map();
    for (let v = 0; v < n; v++) {
      if (!used[v]) continue;
      const r = roots[v];
      if (!pid.has(r)) pid.set(r, pieceOffset + pid.size);
      const x = P[3 * (v + vlo)], y = P[3 * (v + vlo) + 1], z = P[3 * (v + vlo) + 2];
      let b = boxes.get(r);
      if (!b) boxes.set(r, [x, y, z, x, y, z]);
      else {
        if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (z < b[2]) b[2] = z;
        if (x > b[3]) b[3] = x; if (y > b[4]) b[4] = y; if (z > b[5]) b[5] = z;
      }
    }
    pieceOffset += pid.size;
    records.push({ roots, pid, boxes, vlo });
  }
  const pieceCount = pieceOffset;
  stats.pieces = pieceCount;

  // exterior skin: large thin sheets lying against the outer boundary count as paint (not bottom: invisible)
  const outer = []; // Set of global piece ids
  const outerSet = new Set();
  for (const rec of records) {
    for (const [root, b] of rec.boxes) {
      const d = [b[3] - b[0], b[4] - b[1], b[5] - b[2]];
      const thin = d.indexOf(Math.min(...d));
      const rest = [...d].sort((a, c) => a - c);
      if (rest[2] < 0.12 * maxDim || rest[1] < 0.06 * maxDim || rest[0] > 0.04 * maxDim) continue;
      if ((b[thin] - lo[thin] < margin && thin !== 1) || hi[thin] - b[thin + 3] < margin) outerSet.add(rec.pid.get(root));
    }
  }

  const useMtl = mtlMap && mtlMap.size > 0;
  // without an MTL, finish comes from piece size (transfer_materials_to_obj.py rules)
  const sizeRule = (b) => {
    const d = [(b[3] - b[0]) * scale, (b[4] - b[1]) * scale, (b[5] - b[2]) * scale].sort((a, c) => a - c);
    return d[2] > 0.3 ? PAINT : STEEL;
  };

  // vertex streams per (object, glass); glass only exists on the MTL path
  const meshesOut = [];
  const partCounts = []; // per mesh: Uint32Array[pieceCount] vertex tallies, for the pieces.bin part byte
  const unknown = new Set();
  for (let oi = 0; oi < objects.length; oi++) {
    const obj = objects[oi], rec = records[oi];
    for (const wantGlass of [false, true]) {
      progress(`Building mesh “${obj.name}${wantGlass ? ' (glass)' : ''}”…`, oi / objects.length);
      await tick();
      const remap = new Map();
      const Pm = new Grow(Float32Array), Nm = new Grow(Int16Array), Em = new Grow(Float32Array);
      const Dm = new Grow(Float32Array), Cm = new Grow(Uint8Array), Mm = new Grow(Uint8Array), Im = new Grow(Uint32Array);
      const tally = new Uint32Array(pieceCount);
      for (let bi = 0; bi < obj.blocks.length; bi++) {
        const block = obj.blocks[bi];
        let [metal, rough, kind] = useMtl ? classify(block.mtl) : [0, 0.5, ''];
        const weldRef = block.group.toLowerCase().includes('fillet weld');
        if (weldRef) { metal = 0; rough = 0.55; kind = 'paint'; }
        const glass = kind === 'glass';
        if (glass !== wantGlass) continue;
        let col = null, pbr = null;
        if (useMtl) {
          if (!mtlMap.has(block.mtl)) unknown.add(block.mtl);
          const kd = weldRef ? [0.12, 0.12, 0.12] : baseColor(block.mtl, kind, mtlMap.get(block.mtl) || [0.7, 0.7, 0.7]);
          col = kd.map((c) => Math.round(Math.min(Math.max(c, 0), 1) * 255));
          pbr = [Math.round(metal * 255), Math.round(rough * 255), kind === 'paint' ? 255 : 0];
        }
        const tv = block.v.a, tn = block.n.a, len = block.v.n;
        for (let t = 0; t < len; t++) {
          const v = tv[t], nI = tn[t];
          const root = rec.roots[v - rec.vlo];
          const id = rec.pid.get(root);
          let c = col, m = pbr;
          if (!useMtl) { const rule = sizeRule(rec.boxes.get(root)); c = rule[0]; m = rule[1]; }
          const key = v + '|' + nI + '|' + c[0] + ',' + c[1] + ',' + c[2] + ',' + m[0] + ',' + m[1] + ',' + m[2];
          let w = remap.get(key);
          if (w === undefined) {
            w = Pm.n / 3;
            remap.set(key, w);
            Pm.push3((P[3 * v] + shift[0]) * scale, (P[3 * v + 1] + shift[1]) * scale, (P[3 * v + 2] + shift[2]) * scale);
            const ns = nI >= 0 ? N0 : SN, no = nI >= 0 ? 3 * nI : 3 * v;
            Nm.ensure(4);
            Nm.a[Nm.n++] = Math.round(ns[no] * 32767); Nm.a[Nm.n++] = Math.round(ns[no + 1] * 32767);
            Nm.a[Nm.n++] = Math.round(ns[no + 2] * 32767); Nm.a[Nm.n++] = 0;
            const b = rec.boxes.get(root);
            // assembly centre is the origin in x/z and half height in y
            Em.push3(((b[0] + b[3]) / 2 + shift[0]) * scale, ((b[1] + b[4]) / 2 + shift[1]) * scale - height / 2, ((b[2] + b[5]) / 2 + shift[2]) * scale);
            Dm.push(id);
            Cm.ensure(4); Cm.a[Cm.n++] = c[0]; Cm.a[Cm.n++] = c[1]; Cm.a[Cm.n++] = c[2]; Cm.a[Cm.n++] = 255;
            Mm.ensure(4); Mm.a[Mm.n++] = m[0]; Mm.a[Mm.n++] = m[1];
            Mm.a[Mm.n++] = !wantGlass && outerSet.has(id) ? 255 : m[2]; Mm.a[Mm.n++] = 255;
            tally[id]++;
          }
          Im.push(w);
        }
      }
      if (!Im.n) continue;
      meshesOut.push({
        name: obj.name + (wantGlass ? ' (glass)' : ''),
        P: Pm.trim(), N: Nm.trim(), E: Em.trim(), D: Dm.trim(), C: Cm.trim(), M: Mm.trim(), I: Im.trim(),
      });
      partCounts.push(tally);
      stats.meshes.push({ name: meshesOut[meshesOut.length - 1].name, verts: Pm.n / 3, tris: Im.n / 3 });
    }
  }
  if (unknown.size) stats.unknownMaterials = [...unknown].slice(0, 10);

  // pieces.bin: [count*6 float32 boxes (full-detail, final coords)][count byte: owning mesh index]
  const piecesBuf = new ArrayBuffer(pieceCount * 25);
  const pbox = new Float32Array(piecesBuf, 0, pieceCount * 6);
  const ppart = new Uint8Array(piecesBuf, pieceCount * 24, pieceCount);
  pbox.fill(Infinity);
  for (const rec of records) {
    for (const [root, b] of rec.boxes) {
      const id = rec.pid.get(root), o = id * 6;
      for (let k = 0; k < 3; k++) {
        pbox[o + k] = (b[k] + shift[k]) * scale;
        pbox[o + 3 + k] = (b[3 + k] + shift[k]) * scale;
      }
    }
  }
  for (let id = 0; id < pieceCount; id++) {
    let best = 0, bestN = -1;
    for (let mi = 0; mi < partCounts.length; mi++) if (partCounts[mi][id] > bestN) { bestN = partCounts[mi][id]; best = mi; }
    ppart[id] = Math.min(best, 255);
  }

  const size = [0, 1, 2].map((k) => (hi[k] - lo[k]) * scale);
  stats.size = size;
  return { meshes: meshesOut, piecesBin: piecesBuf, pieceCount, bounds: { lo, hi, shift, scale, height }, stats };
}

// ---------- web pass: simplify -> quantize -> meshopt encode -> GLB ----------
export async function buildGlb(model, opts, { encoder, simplifier }, progress = () => {}) {
  const ratio = opts.ratio ?? 0.1;      // keep this fraction of triangles
  const error = opts.error ?? 0.01;     // simplifier error limit, relative to mesh extents
  await encoder.ready;
  await simplifier.ready;

  // quantization grid shared by every mesh: translation = full-model min, scale = largest extent
  const qmin = [Infinity, Infinity, Infinity], qmax = [-Infinity, -Infinity, -Infinity];
  for (const m of model.meshes) {
    const p = m.P;
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
      if (p[i + k] < qmin[k]) qmin[k] = p[i + k];
      if (p[i + k] > qmax[k]) qmax[k] = p[i + k];
    }
  }
  const qscale = Math.max(qmax[0] - qmin[0], qmax[1] - qmin[1], qmax[2] - qmin[2]) || 1;

  const binParts = [];
  let binOffset = 0, virtOffset = 0;
  const bufferViews = [], accessors = [], meshes = [], nodes = [];
  const align = (x, a) => Math.ceil(x / a) * a;

  function addStream(bytes, count, stride, mode, accProps, vertexTarget) {
    const enc = mode === 'TRIANGLES'
      ? encoder.encodeIndexBuffer(bytes, count, stride)
      // vertex codec version 0: the three.js r160 decoder used by the viewers doesn't know version 1
      : encoder.encodeVertexBufferLevel
        ? encoder.encodeVertexBufferLevel(bytes, count, stride, 2, 0)
        : encoder.encodeVertexBuffer(bytes, count, stride);
    const pad = align(enc.length, 8) - enc.length;
    binParts.push(enc);
    if (pad) binParts.push(new Uint8Array(pad));
    const view = {
      buffer: 1, byteOffset: virtOffset, byteLength: count * stride,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: binOffset, byteLength: enc.length, byteStride: stride, mode, count } },
    };
    if (vertexTarget) view.byteStride = stride;
    binOffset += enc.length + pad;
    virtOffset = align(virtOffset + count * stride, 8);
    bufferViews.push(view);
    accessors.push({ bufferView: bufferViews.length - 1, count, ...accProps });
    return accessors.length - 1;
  }

  const outStats = [];
  for (let mi = 0; mi < model.meshes.length; mi++) {
    const m = model.meshes[mi];
    progress(`Optimizing “${m.name}”…`, mi / model.meshes.length);
    await tick();

    // 1. simplify (piece boundaries and attribute seams are topological borders, so pieces survive)
    let I = m.I;
    if (ratio < 1) {
      const target = Math.max(3, Math.floor((I.length * ratio) / 3) * 3);
      [I] = simplifier.simplify(I, m.P, 3, target, error, []);
    }

    // 2. drop unused vertices
    const vcount0 = m.P.length / 3;
    const remap = new Int32Array(vcount0).fill(-1);
    let unique = 0;
    for (let i = 0; i < I.length; i++) if (remap[I[i]] < 0) remap[I[i]] = unique++;
    const idx = new Uint32Array(I.length);
    for (let i = 0; i < I.length; i++) idx[i] = remap[I[i]];
    const gather = (src, comp, Type) => {
      const dst = new Type(unique * comp);
      for (let v = 0; v < vcount0; v++) {
        const w = remap[v];
        if (w < 0) continue;
        for (let k = 0; k < comp; k++) dst[w * comp + k] = src[v * comp + k];
      }
      return dst;
    };
    let P = gather(m.P, 3, Float32Array), N = gather(m.N, 4, Int16Array), E = gather(m.E, 3, Float32Array);
    let D = gather(m.D, 1, Float32Array), C = gather(m.C, 4, Uint8Array), M = gather(m.M, 4, Uint8Array);

    // 3. reorder for vertex cache + compression
    const [rm, unique2] = encoder.reorderMesh(idx, true, true);
    const apply = (src, comp, Type) => {
      const dst = new Type(unique2 * comp);
      for (let v = 0; v < unique; v++) {
        const w = rm[v];
        if (w === 0xffffffff) continue;
        for (let k = 0; k < comp; k++) dst[w * comp + k] = src[v * comp + k];
      }
      return dst;
    };
    P = apply(P, 3, Float32Array); N = apply(N, 4, Int16Array); E = apply(E, 3, Float32Array);
    D = apply(D, 1, Float32Array); C = apply(C, 4, Uint8Array); M = apply(M, 4, Uint8Array);
    const count = unique2;

    // 4. quantize positions to normalized int16 on the shared grid (KHR_mesh_quantization)
    const Q = new Int16Array(count * 4);
    // accessor min/max hold raw stored values: integers for quantized accessors (glTF spec)
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < count; v++) for (let k = 0; k < 3; k++) {
      const q = Math.round(((P[v * 3 + k] - qmin[k]) / qscale) * 32767);
      Q[v * 4 + k] = q;
      if (q < mn[k]) mn[k] = q;
      if (q > mx[k]) mx[k] = q;
    }

    // 5. meshopt-encode every stream
    const u8 = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const attr = {
      POSITION: addStream(u8(Q), count, 8, 'ATTRIBUTES', { componentType: 5122, type: 'VEC3', normalized: true, min: mn, max: mx }, true),
      NORMAL: addStream(u8(N), count, 8, 'ATTRIBUTES', { componentType: 5122, type: 'VEC4', normalized: true }, true),
      _EXPLODE: addStream(u8(E), count, 12, 'ATTRIBUTES', { componentType: 5126, type: 'VEC3' }, true),
      _PIECE: addStream(u8(D), count, 4, 'ATTRIBUTES', { componentType: 5126, type: 'SCALAR' }, true),
      _BASECOLOR: addStream(u8(C), count, 4, 'ATTRIBUTES', { componentType: 5121, type: 'VEC4', normalized: true }, true),
      _PBR: addStream(u8(M), count, 4, 'ATTRIBUTES', { componentType: 5121, type: 'VEC4', normalized: true }, true),
    };
    const indices = addStream(u8(idx), idx.length, 4, 'TRIANGLES', { componentType: 5125, type: 'SCALAR' }, false);
    meshes.push({ name: m.name, primitives: [{ attributes: attr, indices, mode: 4 }] });
    nodes.push({ name: m.name, mesh: meshes.length - 1, translation: qmin, scale: [qscale, qscale, qscale] });
    outStats.push({ name: m.name, verts: count, tris: idx.length / 3 });
  }

  const gltf = {
    asset: { version: '2.0', generator: 'mesh-optimizer (web)' },
    extensionsUsed: ['EXT_meshopt_compression', 'KHR_mesh_quantization'],
    extensionsRequired: ['EXT_meshopt_compression', 'KHR_mesh_quantization'],
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes, meshes, accessors, bufferViews,
    buffers: [
      { byteLength: binOffset },
      { byteLength: virtOffset, extensions: { EXT_meshopt_compression: { fallback: true } } },
    ],
  };
  let js = new TextEncoder().encode(JSON.stringify(gltf));
  const jsPad = align(js.length, 4) - js.length;
  if (jsPad) { const j2 = new Uint8Array(js.length + jsPad); j2.set(js); j2.fill(0x20, js.length); js = j2; }
  const total = 12 + 8 + js.length + 8 + binOffset;
  const glb = new Uint8Array(total);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true);
  glb.set(js, 20);
  dv.setUint32(20 + js.length, binOffset, true); dv.setUint32(24 + js.length, 0x004e4942, true);
  let o = 28 + js.length;
  for (const part of binParts) { glb.set(part, o); o += part.length; }
  return { glb: glb.buffer, outStats };
}
