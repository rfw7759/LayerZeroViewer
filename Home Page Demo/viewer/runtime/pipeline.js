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

export function getMaterialFinish(name) {
  const [metalness, roughness, kind] = classify(name);
  const rgb = kind === 'paint' ? PAINT[0]
    : kind === 'copper' ? baseColor(name, kind, [0.7, 0.7, 0.7]).map((v) => Math.round(v * 255))
    : metalness >= 0.85 ? STEEL[0] : null;
  return {
    metalness, roughness,
    ...(rgb ? { color: '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('') } : {}),
  };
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
  // material report: every usemtl name with its classified finish
  if (useMtl) {
    const seen = new Map();
    for (const o of objects) for (const b of o.blocks) {
      if (seen.has(b.mtl)) continue;
      const [metal, rough, kind] = classify(b.mtl);
      seen.set(b.mtl, `${b.mtl} → ${kind || 'satin'} (metal ${metal}, rough ${rough})`);
    }
    stats.materials = [...seen.values()];
  } else {
    stats.materials = ['(no MTL — size rules: long parts = paint, small parts = steel)'];
  }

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

// Seam-aware normal fix (default): recompute directions from the decimated faces, keeping the
// source smooth/hard splits. Where a face disagrees with the vertex's smooth average by more than
// the angle (e.g. a big flat door panel vs its rolled edge), that corner is hardened — this kills
// the gradient smears decimation leaves on large planes while curved surfaces stay smooth and the
// vertex count barely grows.
function recomputeNormalsSeams(mesh, I, angleDeg) {
  const { P } = mesh;
  const count = P.length / 3, nf = I.length / 3;
  // area-weighted face normals + unit copies
  const fN = new Float32Array(nf * 3), fU = new Float32Array(nf * 3);
  for (let f = 0; f < nf; f++) {
    const a = I[f * 3] * 3, b = I[f * 3 + 1] * 3, c = I[f * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    fN[f * 3] = nx; fN[f * 3 + 1] = ny; fN[f * 3 + 2] = nz;
    const l = Math.hypot(nx, ny, nz) || 1;
    fU[f * 3] = nx / l; fU[f * 3 + 1] = ny / l; fU[f * 3 + 2] = nz / l;
  }
  // per-vertex smooth average (within the existing splits) + CSR face incidence per vertex
  const avg = new Float32Array(count * 3);
  const cnt = new Uint32Array(count + 1);
  for (let i = 0; i < I.length; i++) {
    const v = I[i];
    avg[v * 3] += fN[(i / 3 | 0) * 3]; avg[v * 3 + 1] += fN[(i / 3 | 0) * 3 + 1]; avg[v * 3 + 2] += fN[(i / 3 | 0) * 3 + 2];
    cnt[v + 1]++;
  }
  for (let v = 0; v < count; v++) {
    const l = Math.hypot(avg[v * 3], avg[v * 3 + 1], avg[v * 3 + 2]);
    if (l > 1e-20) { avg[v * 3] /= l; avg[v * 3 + 1] /= l; avg[v * 3 + 2] /= l; }
    cnt[v + 1] += cnt[v];
  }
  const inc = new Uint32Array(I.length);
  const cur = cnt.slice(0, count);
  for (let i = 0; i < I.length; i++) inc[cur[I[i]]++] = (i / 3) | 0;

  const cos = Math.cos((angleDeg * Math.PI) / 180);
  const out = new Map();
  const newIdx = new Uint32Array(I.length);
  const P2 = new Grow(Float32Array), N2 = new Grow(Int16Array), E2 = new Grow(Float32Array);
  const D2 = new Grow(Float32Array), C2 = new Grow(Uint8Array), M2 = new Grow(Uint8Array);
  const emit = (v, nx, ny, nz) => {
    const key = v + '|' + Math.round(nx * 511) + ',' + Math.round(ny * 511) + ',' + Math.round(nz * 511);
    let w = out.get(key);
    if (w === undefined) {
      w = P2.n / 3;
      out.set(key, w);
      P2.push3(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
      N2.ensure(4);
      N2.a[N2.n++] = Math.round(nx * 32767); N2.a[N2.n++] = Math.round(ny * 32767); N2.a[N2.n++] = Math.round(nz * 32767); N2.a[N2.n++] = 0;
      E2.push3(mesh.E[v * 3], mesh.E[v * 3 + 1], mesh.E[v * 3 + 2]);
      D2.push(mesh.D[v]);
      C2.ensure(4); M2.ensure(4);
      for (let k = 0; k < 4; k++) { C2.a[C2.n++] = mesh.C[v * 4 + k]; M2.a[M2.n++] = mesh.M[v * 4 + k]; }
    }
    return w;
  };
  for (let f = 0; f < nf; f++) {
    const fx = fU[f * 3], fy = fU[f * 3 + 1], fz = fU[f * 3 + 2];
    for (let c = 0; c < 3; c++) {
      const v = I[f * 3 + c];
      if (fx * avg[v * 3] + fy * avg[v * 3 + 1] + fz * avg[v * 3 + 2] >= cos) {
        // face agrees with the smooth average: keep it smooth (no split)
        newIdx[f * 3 + c] = emit(v, avg[v * 3], avg[v * 3 + 1], avg[v * 3 + 2]);
      } else {
        // outlier face (flat panel against a bend): harden this corner using the faces that agree with it
        let sx = 0, sy = 0, sz = 0;
        for (let j = cnt[v]; j < cnt[v + 1]; j++) {
          const q = inc[j];
          if (fU[q * 3] * fx + fU[q * 3 + 1] * fy + fU[q * 3 + 2] * fz >= cos) {
            sx += fN[q * 3]; sy += fN[q * 3 + 1]; sz += fN[q * 3 + 2];
          }
        }
        const l = Math.hypot(sx, sy, sz);
        newIdx[f * 3 + c] = l > 1e-20 ? emit(v, sx / l, sy / l, sz / l) : emit(v, fx, fy, fz);
      }
    }
  }
  return { P: P2.trim(), N: N2.trim(), E: E2.trim(), D: D2.trim(), C: C2.trim(), M: M2.trim(), I: newIdx };
}

// Maya-style soften/harden: recompute normals from the (decimated) geometry with a crease angle.
// Vertices are welded by position so smoothing crosses the splits the source arrived with; corners
// whose adjacent faces disagree by more than the angle get re-split into hard edges.
function recomputeNormals(mesh, I, angleDeg) {
  const { P } = mesh;
  const count = P.length / 3, nf = I.length / 3;
  const gid = new Int32Array(count);
  let ng = 0;
  {
    const map = new Map();
    for (let v = 0; v < count; v++) {
      const k = Math.round(P[v * 3] * 1e5) + ',' + Math.round(P[v * 3 + 1] * 1e5) + ',' + Math.round(P[v * 3 + 2] * 1e5);
      let g = map.get(k);
      if (g === undefined) { g = map.size; map.set(k, g); }
      gid[v] = g;
    }
    ng = map.size;
  }
  // area-weighted face normals + unit copies
  const fN = new Float32Array(nf * 3), fU = new Float32Array(nf * 3);
  for (let f = 0; f < nf; f++) {
    const a = I[f * 3] * 3, b = I[f * 3 + 1] * 3, c = I[f * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    fN[f * 3] = nx; fN[f * 3 + 1] = ny; fN[f * 3 + 2] = nz;
    const l = Math.hypot(nx, ny, nz) || 1;
    fU[f * 3] = nx / l; fU[f * 3 + 1] = ny / l; fU[f * 3 + 2] = nz / l;
  }
  // faces incident to each position group (CSR)
  const cnt = new Uint32Array(ng + 1);
  for (let i = 0; i < I.length; i++) cnt[gid[I[i]] + 1]++;
  for (let g = 0; g < ng; g++) cnt[g + 1] += cnt[g];
  const inc = new Uint32Array(I.length);
  const cur = cnt.slice(0, ng);
  for (let i = 0; i < I.length; i++) inc[cur[gid[I[i]]]++] = (i / 3) | 0;

  const cos = Math.cos((angleDeg * Math.PI) / 180);
  const out = new Map();
  const newIdx = new Uint32Array(I.length);
  const P2 = new Grow(Float32Array), N2 = new Grow(Int16Array), E2 = new Grow(Float32Array);
  const D2 = new Grow(Float32Array), C2 = new Grow(Uint8Array), M2 = new Grow(Uint8Array);
  for (let f = 0; f < nf; f++) {
    const fx = fU[f * 3], fy = fU[f * 3 + 1], fz = fU[f * 3 + 2];
    for (let c = 0; c < 3; c++) {
      const v = I[f * 3 + c], g = gid[v];
      let sx = 0, sy = 0, sz = 0;
      for (let j = cnt[g]; j < cnt[g + 1]; j++) {
        const q = inc[j];
        if (fU[q * 3] * fx + fU[q * 3 + 1] * fy + fU[q * 3 + 2] * fz >= cos) {
          sx += fN[q * 3]; sy += fN[q * 3 + 1]; sz += fN[q * 3 + 2];
        }
      }
      const l = Math.hypot(sx, sy, sz);
      const nx = l > 1e-20 ? sx / l : fx, ny = l > 1e-20 ? sy / l : fy, nz = l > 1e-20 ? sz / l : fz;
      const key = v + '|' + Math.round(nx * 511) + ',' + Math.round(ny * 511) + ',' + Math.round(nz * 511);
      let w = out.get(key);
      if (w === undefined) {
        w = P2.n / 3;
        out.set(key, w);
        P2.push3(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
        N2.ensure(4);
        N2.a[N2.n++] = Math.round(nx * 32767); N2.a[N2.n++] = Math.round(ny * 32767); N2.a[N2.n++] = Math.round(nz * 32767); N2.a[N2.n++] = 0;
        E2.push3(mesh.E[v * 3], mesh.E[v * 3 + 1], mesh.E[v * 3 + 2]);
        D2.push(mesh.D[v]);
        C2.ensure(4); M2.ensure(4);
        for (let k = 0; k < 4; k++) { C2.a[C2.n++] = mesh.C[v * 4 + k]; M2.a[M2.n++] = mesh.M[v * 4 + k]; }
      }
      newIdx[f * 3 + c] = w;
    }
  }
  return { P: P2.trim(), N: N2.trim(), E: E2.trim(), D: D2.trim(), C: C2.trim(), M: M2.trim(), I: newIdx };
}

// ---------- web pass: simplify -> (normals) -> quantize -> meshopt encode -> GLB ----------
// Split in two so the normal pass can be re-run on cached simplified geometry (fast lookdev):
//   simplifyMeshes(model, …)  — decimate + compact; the expensive part
//   packGlb(simplified, …)    — crease-angle normals, reorder, quantize, encode, write the GLB

export async function simplifyMeshes(model, opts, { simplifier }, progress = () => {}) {
  const ratio = opts.ratio ?? 0.1;      // keep this fraction of triangles
  const flags = opts.lockEdges ? ['LockBorder', 'PreserveFolds'] : [];
  // absolute error (metres) protects small details: a 1 mm budget is 1 mm on a bolt and on a door
  // alike, where a relative budget lets the simplifier crush anything smaller than model·error
  let error = opts.error ?? 0.01;
  if (opts.errorAbs != null) { flags.push('ErrorAbsolute'); error = opts.errorAbs; }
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

  const out = [];
  for (let mi = 0; mi < model.meshes.length; mi++) {
    const m = model.meshes[mi];
    progress(`Decimating “${m.name}”…`, mi / model.meshes.length);
    await tick();

    // simplify (piece boundaries and attribute seams are topological borders, so pieces survive;
    // LockBorder pins those border vertices exactly, preserving hard edges at the cost of reduction)
    let I = m.I;
    if (ratio < 1) {
      const target = Math.max(3, Math.floor((I.length * ratio) / 3) * 3);
      [I] = simplifier.simplify(I, m.P, 3, target, error, flags);
    }

    // drop unused vertices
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
    out.push({
      name: m.name,
      P: gather(m.P, 3, Float32Array), N: gather(m.N, 4, Int16Array), E: gather(m.E, 3, Float32Array),
      D: gather(m.D, 1, Float32Array), C: gather(m.C, 4, Uint8Array), M: gather(m.M, 4, Uint8Array),
      I: idx,
    });
  }
  return { meshes: out, qmin, qscale };
}

export async function packGlb(simplified, opts, { encoder }, progress = () => {}) {
  const portable = opts.portable || false;                 // standard GLB (COLOR_0 + materials) instead of viewer attrs
  const normalMode = opts.normalMode ?? 'seams';           // 'seams' (default) | 'auto' (crease angle) | 'keep'
  const normalAngle = normalMode === 'auto' ? (opts.normalAngle ?? 30) : null;
  await encoder.ready;
  const { qmin, qscale } = simplified;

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
  for (let mi = 0; mi < simplified.meshes.length; mi++) {
    const m = simplified.meshes[mi];
    progress(`Packing “${m.name}”…`, mi / simplified.meshes.length);
    await tick();
    let { P, N, E, D, C, M } = m;
    let idx2 = m.I, unique1 = P.length / 3;

    if (normalMode === 'seams') {
      // fix normal directions, keeping source seams; harden corners that fight the smooth average
      const r = recomputeNormalsSeams({ P, N, E, D, C, M }, m.I, opts.normalAngle ?? 35);
      P = r.P; N = r.N; E = r.E; D = r.D; C = r.C; M = r.M; idx2 = r.I;
      unique1 = P.length / 3;
    } else if (normalAngle != null) {
      // crease-angle recompute: re-splits hard edges (adds verts/size)
      const r = recomputeNormals({ P, N, E, D, C, M }, m.I, normalAngle);
      P = r.P; N = r.N; E = r.E; D = r.D; C = r.C; M = r.M; idx2 = r.I;
      unique1 = P.length / 3;
    } else {
      idx2 = m.I.slice();   // reorderMesh rewrites indices in place: keep the cached copy intact
    }

    // reorder for vertex cache + compression
    const [rm, unique2] = encoder.reorderMesh(idx2, true, true);
    const apply = (src, comp, Type) => {
      const dst = new Type(unique2 * comp);
      for (let v = 0; v < unique1; v++) {
        const w = rm[v];
        if (w === 0xffffffff) continue;
        for (let k = 0; k < comp; k++) dst[w * comp + k] = src[v * comp + k];
      }
      return dst;
    };
    P = apply(P, 3, Float32Array); N = apply(N, 4, Int16Array); E = apply(E, 3, Float32Array);
    D = apply(D, 1, Float32Array); C = apply(C, 4, Uint8Array); M = apply(M, 4, Uint8Array);
    const count = unique2;
    const idxOut = idx2;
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
    const isGlass = / \(glass\)$/.test(m.name);
    const attr = {
      POSITION: addStream(u8(Q), count, 8, 'ATTRIBUTES', { componentType: 5122, type: 'VEC3', normalized: true, min: mn, max: mx }, true),
      // stored as 4 shorts for alignment, declared VEC3 + byteStride 8 so Blender etc. import it
      NORMAL: addStream(u8(N), count, 8, 'ATTRIBUTES', { componentType: 5122, type: 'VEC3', normalized: true }, true),
    };
    if (portable) {
      // standard glTF: baked colours as COLOR_0, real materials; no viewer-only attributes
      attr.COLOR_0 = addStream(u8(C), count, 4, 'ATTRIBUTES', { componentType: 5121, type: 'VEC4', normalized: true }, true);
    } else {
      attr._EXPLODE = addStream(u8(E), count, 12, 'ATTRIBUTES', { componentType: 5126, type: 'VEC3' }, true);
      attr._PIECE = addStream(u8(D), count, 4, 'ATTRIBUTES', { componentType: 5126, type: 'SCALAR' }, true);
      attr._BASECOLOR = addStream(u8(C), count, 4, 'ATTRIBUTES', { componentType: 5121, type: 'VEC4', normalized: true }, true);
      attr._PBR = addStream(u8(M), count, 4, 'ATTRIBUTES', { componentType: 5121, type: 'VEC4', normalized: true }, true);
    }
    const indices = addStream(u8(idxOut), idxOut.length, 4, 'TRIANGLES', { componentType: 5125, type: 'SCALAR' }, false);
    const prim = { attributes: attr, indices, mode: 4 };
    if (portable) prim.material = isGlass ? 1 : 0;
    meshes.push({ name: m.name, primitives: [prim] });
    nodes.push({ name: m.name, mesh: meshes.length - 1, translation: qmin, scale: [qscale, qscale, qscale] });
    outStats.push({ name: m.name, verts: count, tris: idxOut.length / 3 });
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
  if (portable) {
    gltf.materials = [
      { name: 'Surface', pbrMetallicRoughness: { metallicFactor: 0.4, roughnessFactor: 0.5 } },
      { name: 'Glass', alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.25], metallicFactor: 0, roughnessFactor: 0.1 } },
    ];
  }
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

// one-shot convenience: simplify + pack in a single call
export async function buildGlb(model, opts, codecs, progress = () => {}) {
  const simplified = await simplifyMeshes(model, opts, codecs, progress);
  const res = await packGlb(simplified, opts, codecs, progress);
  res.simplified = simplified;
  return res;
}

// ---------- GLB input: simplify + meshopt-compress geometry, keep everything else ----------
// Repacks an (uncompressed) glTF binary while preserving the document: named materials, textures,
// animations, skins and the node hierarchy all survive; only mesh geometry is decimated/encoded.
const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const TYPE_N = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

export function parseGlb(buffer) {
  const dv = new DataView(buffer);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('Not a .glb file');
  const jlen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jlen)));
  let bin = null, o = 20 + jlen;
  while (o + 8 <= buffer.byteLength) {
    const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true);
    if (type === 0x004e4942) { bin = new Uint8Array(buffer, o + 8, len); break; }
    o += 8 + len;
  }
  if ((json.buffers || []).some((b) => b.uri)) throw new Error('External .bin buffers are not supported — use a self-contained .glb');
  return { json, bin: bin || new Uint8Array(0) };
}

export function serializeGlb(json, bin) {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4, binLength = Math.ceil(bin.length / 4) * 4;
  const output = new Uint8Array(28 + jsonLength + binLength), view = new DataView(output.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, output.length, true);
  view.setUint32(12, jsonLength, true); view.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + jsonLength); output.set(text, 20);
  view.setUint32(20 + jsonLength, binLength, true); view.setUint32(24 + jsonLength, 0x004e4942, true);
  output.set(bin, 28 + jsonLength);
  return output.buffer;
}

function readAccessorTight(json, bin, ai) {
  const a = json.accessors[ai];
  if (a.sparse) throw new Error('Sparse accessors are not supported');
  const [T, cs] = COMP[a.componentType], n = TYPE_N[a.type];
  const out = new T(a.count * n);
  if (a.bufferView === undefined) return { a, array: out, elemBytes: n * cs };
  const bv = json.bufferViews[a.bufferView];
  if (bv.extensions && bv.extensions.EXT_meshopt_compression) throw new Error('Input is already meshopt-compressed');
  const base = bin.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0);
  const tight = n * cs, stride = bv.byteStride || tight;
  if (stride === tight) {
    // copy through a fresh buffer so alignment never matters
    const raw = bin.buffer.slice(base, base + a.count * tight);
    out.set(new T(raw));
  } else {
    const dv = new DataView(bin.buffer);
    const get = { 1: T === Int8Array ? dv.getInt8.bind(dv) : dv.getUint8.bind(dv),
                  2: T === Int16Array ? (p) => dv.getInt16(p, true) : (p) => dv.getUint16(p, true),
                  4: T === Float32Array ? (p) => dv.getFloat32(p, true) : (p) => dv.getUint32(p, true) }[cs];
    for (let v = 0; v < a.count; v++) for (let k = 0; k < n; k++) out[v * n + k] = get(base + v * stride + k * cs);
  }
  return { a, array: out, elemBytes: tight };
}

export async function repackGlb(doc, opts, { encoder, simplifier }, progress = () => {}) {
  const ratio = opts.ratio ?? 0.1;
  const flags = opts.lockEdges ? ['LockBorder', 'PreserveFolds'] : [];
  let error = opts.error ?? 0.01;
  if (opts.errorAbs != null) { flags.push('ErrorAbsolute'); error = opts.errorAbs; }
  await encoder.ready;
  await simplifier.ready;
  const { json, bin } = doc;
  const out = structuredClone(json);
  out.asset = out.asset || {};
  out.asset.generator = ((out.asset.generator || '') + ' + mesh-optimizer (web)').trim();

  const binParts = [];
  let binOffset = 0, virtOffset = 0, usedCompression = false, usedQuantization = false;
  const views = [];
  const align = (x, a) => Math.ceil(x / a) * a;
  const pushPart = (bytes) => {
    const pad = align(bytes.length, 8) - bytes.length;
    binParts.push(bytes);
    if (pad) binParts.push(new Uint8Array(pad));
    const at = binOffset;
    binOffset += bytes.length + pad;
    return at;
  };
  const addRaw = (bytes, byteStride) => {
    const v = { buffer: 0, byteOffset: pushPart(bytes), byteLength: bytes.length };
    if (byteStride) v.byteStride = byteStride;
    views.push(v);
    return views.length - 1;
  };
  const packedStreams = new Map();
  const addPacked = (bytes, count, stride, mode, vertexTarget, filter) => {
    if (stride % 4 || stride > 256) return addRaw(bytes, vertexTarget ? stride : undefined); // codec needs 4-byte strides
    usedCompression = true;
    const enc = mode === 'TRIANGLES'
      ? encoder.encodeIndexBuffer(bytes, count, stride)
      : encoder.encodeVertexBufferLevel
        ? encoder.encodeVertexBufferLevel(bytes, count, stride, 2, 0)   // codec v0 for the three r160 decoder
        : encoder.encodeVertexBuffer(bytes, count, stride);
    let key, matches;
    if (opts.compactGeometry) {
      let hash = 2166136261;
      for (const byte of enc) hash = Math.imul(hash ^ byte, 16777619);
      key = `${mode}:${count}:${stride}:${!!vertexTarget}:${filter || ''}:${enc.length}:${hash}`;
      matches = packedStreams.get(key) || [];
      for (const match of matches) {
        if (enc.every((byte, i) => byte === match.bytes[i])) return match.view;
      }
    }
    const v = {
      buffer: -1, byteOffset: virtOffset, byteLength: count * stride,  // -1 -> fallback buffer, fixed up below
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: pushPart(enc), byteLength: enc.length, byteStride: stride, mode, count } },
    };
    if (filter) v.extensions.EXT_meshopt_compression.filter = filter;
    if (vertexTarget) v.byteStride = stride;
    virtOffset = align(virtOffset + count * stride, 8);
    views.push(v);
    if (opts.compactGeometry) {
      matches.push({ bytes: enc, view: views.length - 1 });
      packedStreams.set(key, matches);
    }
    return views.length - 1;
  };
  const u8 = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

  const processed = new Set(); // accessor indices already rewritten
  const sourceAccessors = new Map();
  const cloneAccessor = (ai) => {
    out.accessors.push(structuredClone(out.accessors[ai]));
    const copy = out.accessors.length - 1;
    sourceAccessors.set(copy, sourceAccessors.get(ai) ?? ai);
    return copy;
  };
  const sourceAccessor = (ai) => sourceAccessors.get(ai) ?? ai;

  // vertex-count totals for the report
  let outTris = 0, outVerts = 0;

  const meshes = out.meshes || [];
  for (let mi = 0; mi < meshes.length; mi++) {
    const mesh = meshes[mi];
    progress(`Optimizing “${mesh.name || 'mesh ' + mi}”…`, mi / meshes.length);
    await tick();
    const meshNodes = (out.nodes || []).filter((node) => node.mesh === mi);
    const compact = opts.compactGeometry && mesh.primitives.every((prim) =>
      (prim.mode ?? 4) === 4 && !prim.targets && prim.attributes.JOINTS_0 === undefined &&
      json.accessors[sourceAccessor(prim.attributes.POSITION)]?.componentType === 5126) &&
      meshNodes.every((node) => node.skin === undefined && !node.extensions?.EXT_mesh_gpu_instancing);
    let quantization = null;
    if (compact) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const primitive of mesh.primitives) {
        const { array } = readAccessorTight(json, bin, sourceAccessor(primitive.attributes.POSITION));
        for (let v = 0; v < array.length; v += 3) for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], array[v + k]);
          max[k] = Math.max(max[k], array[v + k]);
        }
      }
      const scale = Math.max(...max.map((value, k) => value - min[k])) || 1;
      const levels = 4095;
      quantization = { min, scale, levels };
      for (const node of meshNodes) {
        const child = out.nodes.length;
        out.nodes.push({ name: (mesh.name || node.name || 'mesh') + '_geometry', mesh: mi,
          translation: min, scale: [scale / levels, scale / levels, scale / levels] });
        delete node.mesh;
        node.children = [...(node.children || []), child];
      }
      usedQuantization = true;
    }
    for (const prim of mesh.primitives || []) {
      const mode = prim.mode ?? 4;
      const simplifiable = mode === 4 && !prim.targets; // morph targets share vertex order: leave untouched
      // dedupe shared accessors: each primitive gets its own copies if a previous one claimed them
      for (const k of Object.keys(prim.attributes)) if (processed.has(prim.attributes[k])) prim.attributes[k] = cloneAccessor(prim.attributes[k]);
      if (prim.indices !== undefined && processed.has(prim.indices)) prim.indices = cloneAccessor(prim.indices);

      const posAI = prim.attributes.POSITION;
      if (posAI === undefined) continue;
      const pos = readAccessorTight(json, bin, sourceAccessor(posAI));
      let I;
      if (prim.indices !== undefined) {
        const ia = readAccessorTight(json, bin, sourceAccessor(prim.indices));
        I = ia.array instanceof Uint32Array ? ia.array : Uint32Array.from(ia.array);
      } else {
        I = new Uint32Array(pos.a.count);
        for (let i = 0; i < I.length; i++) I[i] = i;
      }

      let remap = null, count = pos.a.count, idx = I;
      if (simplifiable && pos.a.componentType === 5126 && ratio < 1) {
        const target = Math.max(3, Math.floor((I.length * ratio) / 3) * 3);
        const normal = quantization && prim.attributes.NORMAL !== undefined
          ? readAccessorTight(json, bin, sourceAccessor(prim.attributes.NORMAL)) : null;
        if (normal && normal.a.componentType === 5126) {
          // Geometry-only collapses can carry bevel normals onto otherwise flat panels.
          [idx] = simplifier.simplifyWithAttributes(I, pos.array, 3, normal.array, 3,
            [0.1, 0.1, 0.1], null, target, error, flags);
        } else {
          [idx] = simplifier.simplify(I, pos.array, 3, target, error, flags);
        }
        // compact + cache/compression order
        remap = new Int32Array(pos.a.count).fill(-1);
        let unique = 0;
        for (let i = 0; i < idx.length; i++) if (remap[idx[i]] < 0) remap[idx[i]] = unique++;
        const idx2 = new Uint32Array(idx.length);
        for (let i = 0; i < idx.length; i++) idx2[i] = remap[idx[i]];
        const [rm] = encoder.reorderMesh(idx2, true, true);
        for (let v = 0; v < remap.length; v++) if (remap[v] >= 0) remap[v] = rm[remap[v]];
        idx = idx2;
        count = unique;
      }

      for (const [name, ai] of Object.entries(prim.attributes)) {
        const src = name === 'POSITION' ? pos : readAccessorTight(json, bin, sourceAccessor(ai));
        const n = TYPE_N[src.a.type];
        let arr = src.array;
        if (remap) {
          const dst = new arr.constructor(count * n);
          for (let v = 0; v < remap.length; v++) {
            const w = remap[v];
            if (w < 0) continue;
            for (let k = 0; k < n; k++) dst[w * n + k] = arr[v * n + k];
          }
          arr = dst;
        }
        const acc = out.accessors[ai];
        const vertexCount = remap ? count : src.a.count;
        if (quantization && name === 'POSITION') {
          const packed = new Uint16Array(vertexCount * 4);
          const min = [quantization.levels, quantization.levels, quantization.levels], max = [0, 0, 0];
          for (let v = 0; v < vertexCount; v++) for (let k = 0; k < 3; k++) {
            const value = Math.max(0, Math.min(quantization.levels, Math.round(
              (arr[v * 3 + k] - quantization.min[k]) / quantization.scale * quantization.levels)));
            packed[v * 4 + k] = value;
            min[k] = Math.min(min[k], value); max[k] = Math.max(max[k], value);
          }
          acc.bufferView = addPacked(u8(packed), vertexCount, 8, 'ATTRIBUTES', true);
          acc.componentType = 5123; delete acc.normalized;
          acc.min = min; acc.max = max;
        } else if (quantization && name === 'NORMAL' && src.a.componentType === 5126) {
          const normals = new Float32Array(vertexCount * 4);
          for (let v = 0; v < vertexCount; v++) normals.set(arr.subarray(v * 3, v * 3 + 3), v * 4);
          const packed = encoder.encodeFilterOct(normals, vertexCount, 4, 8);
          acc.bufferView = addPacked(packed, vertexCount, 4, 'ATTRIBUTES', true, 'OCTAHEDRAL');
          acc.componentType = 5120; acc.normalized = true;
          delete acc.min; delete acc.max;
        } else {
          acc.bufferView = addPacked(u8(arr), vertexCount, src.elemBytes, 'ATTRIBUTES', true);
        }
        delete acc.byteOffset;
        acc.count = remap ? count : src.a.count;
        if (name === 'POSITION' && !quantization) {
          const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
          for (let v = 0; v < arr.length; v += 3) for (let k = 0; k < 3; k++) {
            if (arr[v + k] < mn[k]) mn[k] = arr[v + k];
            if (arr[v + k] > mx[k]) mx[k] = arr[v + k];
          }
          acc.min = mn; acc.max = mx;
        }
        processed.add(ai);
      }
      if (mode === 4) {
        const iv = addPacked(u8(idx), idx.length, 4, 'TRIANGLES', false);
        if (prim.indices === undefined) { out.accessors.push({ componentType: 5125, count: idx.length, type: 'SCALAR' }); prim.indices = out.accessors.length - 1; }
        const acc = out.accessors[prim.indices];
        acc.bufferView = iv; delete acc.byteOffset;
        acc.componentType = 5125; acc.count = idx.length;
        delete acc.min; delete acc.max;
        processed.add(prim.indices);
        outTris += idx.length / 3;
      }
      outVerts += count;
    }
  }

  // everything else (animation samplers, skin matrices, morph targets, stray accessors): raw copy
  for (let ai = 0; ai < (json.accessors || []).length; ai++) {
    if (processed.has(ai)) continue;
    const src = readAccessorTight(json, bin, ai);
    const acc = out.accessors[ai];
    acc.bufferView = addRaw(u8(src.array));
    delete acc.byteOffset;
    processed.add(ai);
  }
  // bufferView-backed images (embedded textures)
  for (const img of out.images || []) {
    if (img.bufferView === undefined) continue;
    const bv = json.bufferViews[img.bufferView];
    const start = bin.byteOffset + (bv.byteOffset || 0);
    img.bufferView = addRaw(new Uint8Array(bin.buffer.slice(start, start + bv.byteLength)));
  }

  if (opts.compactGeometry) {
    const accessors = [], keys = new Map();
    const remap = (out.accessors || []).map((accessor) => {
      const key = JSON.stringify(accessor);
      if (keys.has(key)) return keys.get(key);
      const index = accessors.length;
      accessors.push(accessor);
      keys.set(key, index);
      return index;
    });
    for (const mesh of out.meshes || []) for (const primitive of mesh.primitives || []) {
      for (const name of Object.keys(primitive.attributes)) primitive.attributes[name] = remap[primitive.attributes[name]];
      if (primitive.indices !== undefined) primitive.indices = remap[primitive.indices];
      for (const target of primitive.targets || []) {
        for (const name of Object.keys(target)) target[name] = remap[target[name]];
      }
    }
    for (const animation of out.animations || []) for (const sampler of animation.samplers || []) {
      sampler.input = remap[sampler.input]; sampler.output = remap[sampler.output];
    }
    for (const skin of out.skins || []) {
      if (skin.inverseBindMatrices !== undefined) skin.inverseBindMatrices = remap[skin.inverseBindMatrices];
    }
    out.accessors = accessors;
  }

  out.bufferViews = views;
  out.buffers = [{ byteLength: binOffset }];
  if (usedCompression) {
    out.buffers.push({ byteLength: virtOffset, extensions: { EXT_meshopt_compression: { fallback: true } } });
    for (const v of views) if (v.buffer === -1) v.buffer = 1;
    out.extensionsUsed = [...new Set([...(out.extensionsUsed || []), 'EXT_meshopt_compression'])];
    out.extensionsRequired = [...new Set([...(out.extensionsRequired || []), 'EXT_meshopt_compression'])];
  }
  if (usedQuantization) {
    out.extensionsUsed = [...new Set([...(out.extensionsUsed || []), 'KHR_mesh_quantization'])];
    out.extensionsRequired = [...new Set([...(out.extensionsRequired || []), 'KHR_mesh_quantization'])];
  }

  // Animated materials must remain independent even when their initial values match.
  const animatedMaterials = new Set();
  for (const animation of out.animations || []) for (const channel of animation.channels || []) {
    const pointer = channel.target?.extensions?.KHR_animation_pointer?.pointer;
    const match = pointer?.match(/^\/materials\/(\d+)\//);
    if (match) animatedMaterials.add(Number(match[1]));
  }
  const canonicalize = (value) => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
    }
    return value;
  };
  const uniqueMaterials = [], materialKeys = new Map();
  const materialRemap = (out.materials || []).map((material, index) => {
    const { name, ...properties } = material;
    const key = JSON.stringify(canonicalize(properties));
    if (!animatedMaterials.has(index) && materialKeys.has(key)) return materialKeys.get(key);
    const result = uniqueMaterials.length;
    uniqueMaterials.push(material);
    if (!animatedMaterials.has(index)) materialKeys.set(key, result);
    return result;
  });
  const mergedMaterials = materialRemap.length - uniqueMaterials.length;
  if (mergedMaterials) {
    out.materials = uniqueMaterials;
    for (const mesh of out.meshes || []) for (const primitive of mesh.primitives || []) {
      if (primitive.material !== undefined) primitive.material = materialRemap[primitive.material];
      for (const mapping of primitive.extensions?.KHR_materials_variants?.mappings || []) {
        mapping.material = materialRemap[mapping.material];
      }
    }
    for (const animation of out.animations || []) for (const channel of animation.channels || []) {
      const target = channel.target?.extensions?.KHR_animation_pointer;
      if (target) target.pointer = target.pointer.replace(/^\/materials\/(\d+)\//,
        (_, index) => `/materials/${materialRemap[Number(index)]}/`);
    }
  }

  // info for the report: material + animation names (durations from sampler input curves)
  const materials = (out.materials || []).map((m, i) => m.name || `material ${i}`);
  const animations = (json.animations || []).map((an, i) => {
    let dur = 0;
    for (const s of an.samplers || []) {
      const inp = json.accessors[s.input];
      dur = Math.max(dur, inp.max ? inp.max[0] : (readAccessorTight(json, bin, s.input).array.at(-1) || 0));
    }
    return { name: an.name || `animation ${i}`, duration: dur };
  });

  let js = new TextEncoder().encode(JSON.stringify(out));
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
  return { glb: glb.buffer, outStats: { verts: outVerts, tris: outTris }, info: { materials, animations, mergedMaterials } };
}
