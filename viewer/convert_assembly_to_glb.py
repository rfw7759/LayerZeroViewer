#!/usr/bin/env python3
"""Convert KeyShot-exported OBJ/MTL files that share one coordinate system into a single GLB for the viewer.

  python3 convert_assembly_to_glb.py out.glb --scale 0.6667 "Label=path/a.obj" "Other=path/b.obj"

Each OBJ becomes a mesh (plus "<Label> (glass)" for transparent materials). Per-vertex attributes:
  NORMAL      from the OBJ (KeyShot's hard/soft edges are kept)
  _EXPLODE    piece centre minus assembly centre
  _PIECE      global piece id (a piece = one physical part, even if it has several colours)
  _BASECOLOR  sRGB bytes from the MTL Kd (placeholder greys are recovered from the material name)
  _PBR        metalness, roughness, paint flag (derived from the material name; the MTL only has Kd)
Pure stdlib.
"""
import json, os, re, struct, sys, time
from array import array

# (name pattern, metalness, roughness, kind). First match wins. Patterns run on the lower-cased material name.
RULES = [
    (r'glass|\(clear\)|polycarb|lexan', 0.0, 0.08, 'glass'),
    (r'lcd', 0.0, 0.15, ''),
    (r'powder|powercoat', 0.0, 0.55, 'paint'),
    (r'rubber', 0.0, 0.85, ''),
    (r'thread', 0.9, 0.45, 'thread'),
    (r'copper', 1.0, 0.32, 'copper'),
    (r'brass', 1.0, 0.35, ''),
    (r'bronze', 1.0, 0.4, ''),
    (r'silver', 1.0, 0.3, ''),
    (r'alumin', 0.9, 0.42, ''),
    (r'galvan', 0.85, 0.5, ''),
    (r'steel|hardware|lug_screw', 0.9, 0.4, ''),
    (r'glastic', 0.0, 0.6, 'glastic'),
    (r'plastic|\(dull\)|bezel|label|handle', 0.0, 0.55, ''),
]
COLOR_FIX = {'thread': (0.62, 0.62, 0.64), 'glastic': (0.76, 0.64, 0.42)}   # CAD placeholder colours -> real colour
# Some exports write Kd = exactly 0.7 grey for materials KeyShot defines elsewhere; recover the colour from the name.
NAME_COLORS = [(r'black|oxide', (0.06, 0.06, 0.06)), (r'dark_gr[ae]y', (0.25, 0.25, 0.26)), (r'white|pearl', (0.88, 0.88, 0.87)),
               (r'blue', (0.06, 0.2, 0.7)), (r'red', (0.7, 0.08, 0.08)), (r'green', (0.1, 0.55, 0.15)), (r'yellow', (0.85, 0.7, 0.1)),
               (r'orange', (0.9, 0.4, 0.05)), (r'abb', (0.82, 0.82, 0.8))]


def base_color(mtl, kind, kd):
    if kind in COLOR_FIX:
        return COLOR_FIX[kind]
    if kind == 'copper' and kd[0] <= kd[2]:                                  # e.g. a bluish "Copper_Brushed"
        return (0.78, 0.53, 0.42)
    if all(abs(c - 0.7) < 1e-3 for c in kd):
        for pat, col in NAME_COLORS:
            if re.search(pat, mtl.lower()):
                return col
    return kd


def to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def classify(name):
    low = name.lower()
    for pat, metal, rough, kind in RULES:
        if re.search(pat, low):
            return metal, rough, kind
    return 0.0, 0.5, ''                                                       # unnamed CAD colours: neutral satin


def read_mtl(path):
    out, cur = {}, None
    if not os.path.exists(path):
        return out
    for line in open(path, errors='replace'):
        if line.startswith('newmtl '):
            cur = line[7:].strip()
        elif line.startswith('Kd ') and cur:
            out[cur] = tuple(float(x) for x in line.split()[1:4])
    return out


def read_obj(path):
    """-> positions, normals, blocks [(group, material, array of 0-based triangle indices)]"""
    pos, nor, blocks = array('f'), array('f'), []
    group, mtl, cur = 'default', 'default', None
    with open(path, 'rb') as fh:
        for line in fh:
            h = line[:2]
            if h == b'v ':
                p = line.split(); pos.append(float(p[1])); pos.append(float(p[2])); pos.append(float(p[3]))
            elif h == b'vn':
                p = line.split(); nor.append(float(p[1])); nor.append(float(p[2])); nor.append(float(p[3]))
            elif h == b'f ':
                if cur is None:
                    cur = array('I'); blocks.append((group, mtl, cur))
                nv = len(pos) // 3
                idx = []
                for tok in line.split()[1:]:
                    i = int(tok.split(b'/', 1)[0])
                    idx.append(i - 1 if i > 0 else nv + i)
                for k in range(1, len(idx) - 1):
                    cur.append(idx[0]); cur.append(idx[k]); cur.append(idx[k + 1])
            elif h == b'g ':
                group = line[2:].strip().decode('utf-8', 'replace'); cur = None
            elif line.startswith(b'usemtl '):
                mtl = line[7:].strip().decode('utf-8', 'replace'); cur = None
    if len(nor) != len(pos):
        raise SystemExit(f'{path}: expected one normal per vertex')
    return pos, nor, blocks


def main(argv):
    out_path, scale, inputs = argv[0], 1.0, []
    i = 1
    while i < len(argv):
        if argv[i] == '--scale':
            scale = float(argv[i + 1]); i += 2
        else:
            inputs.append(argv[i].split('=', 1)); i += 1
    t0 = time.time()
    sources = []
    for label, path in inputs:
        pos, nor, blocks = read_obj(path)
        sources.append((label, pos, nor, blocks, read_mtl(os.path.splitext(path)[0] + '.mtl')))
        print(f'{label}: {len(pos)//3:,} verts, {sum(len(b[2]) for b in blocks)//3:,} tris, {len(blocks)} blocks')

    # whole-assembly bounds -> true scale, centred on x/z, sitting on y = 0
    lo = [min(min(s[1][a::3]) for s in sources) for a in range(3)]
    hi = [max(max(s[1][a::3]) for s in sources) for a in range(3)]
    shift = (-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2)

    # pieces: union by triangles, then by identical position inside the same part name (KeyShot splits vertices at
    # hard edges and between colours, so one physical part arrives in many disconnected patches)
    piece_offset = 0
    records = []
    for label, pos, nor, blocks, mtls in sources:
        n = len(pos) // 3
        par = list(range(n))

        def find(x):
            r = x
            while par[r] != r:
                r = par[r]
            while par[x] != r:
                par[x], x = r, par[x]
            return r

        weld = {}
        info = [None] * n                                                       # vertex -> block index
        for b, (group, mtl, tris) in enumerate(blocks):
            for j in range(0, len(tris), 3):
                a = find(tris[j])
                for v in (tris[j + 1], tris[j + 2]):
                    c = find(v)
                    if c != a:
                        par[c] = a
            for v in set(tris):
                info[v] = b
                key = (group, round(pos[3 * v], 4), round(pos[3 * v + 1], 4), round(pos[3 * v + 2], 4))
                other = weld.setdefault(key, v)
                if other != v:
                    ra, rb = find(other), find(v)
                    if ra != rb:
                        par[rb] = ra
        roots = [find(v) for v in range(n)]
        pid, boxes = {}, {}
        for v in range(n):
            if info[v] is None:
                continue
            r = roots[v]
            if r not in pid:
                pid[r] = piece_offset + len(pid)
            x, y, z = pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]
            b = boxes.get(r)
            if b is None:
                boxes[r] = [x, y, z, x, y, z]
            else:
                for k, c in enumerate((x, y, z)):
                    if c < b[k]: b[k] = c
                    if c > b[k + 3]: b[k + 3] = c
        piece_offset += len(pid)
        print(f'{label}: {len(pid):,} pieces')
        records.append((label, pos, nor, blocks, mtls, roots, pid, boxes, info))

    # exterior skin: large thin sheets lying against the outer boundary count as paint, whatever material the CAD gave them
    # (some cabinets have galvanized rear/side panels that ship painted). Bottom plates are not visible, so -y is skipped.
    max_dim = max(hi[a] - lo[a] for a in range(3))
    margin, outer = 0.035 * max_dim, set()
    for rec in records:
        for root, b in rec[7].items():
            d = [b[a + 3] - b[a] for a in range(3)]
            thin = d.index(min(d)); rest = sorted(d)
            if rest[2] < 0.12 * max_dim or rest[1] < 0.06 * max_dim or rest[0] > 0.04 * max_dim:
                continue
            if b[thin] - lo[thin] < margin and thin != 1 or hi[thin] - b[thin + 3] < margin:
                outer.add((rec[0], root))
    print(f'exterior sheets: {len(outer):,}')

    # write
    bin_parts, views, accessors, meshes, nodes = [], [], [], [], []
    offset = 0

    def add(data, target, comp, count, typ, extra=None):
        nonlocal offset
        raw = data.tobytes(); pad = (-len(raw)) % 4
        bin_parts.append(raw + b'\0' * pad)
        views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(raw), 'target': target})
        offset += len(raw) + pad
        a = {'bufferView': len(views) - 1, 'componentType': comp, 'count': count, 'type': typ}
        if extra:
            a.update(extra)
        accessors.append(a)
        return len(accessors) - 1

    unknown = set()
    for label, pos, nor, blocks, mtls, roots, pid, boxes, info in records:
        for glass in (False, True):
            remap, P, N, E, D, C, M, I = {}, array('f'), array('h'), array('f'), array('f'), array('B'), array('B'), array('I')
            for b, (group, mtl, tris) in enumerate(blocks):
                metal, rough, kind = classify(mtl)
                if 'fillet weld' in group.lower():                             # weld references belong to the painted frame
                    metal, rough, kind = 0.0, 0.55, 'paint'
                if (kind == 'glass') != glass:
                    continue
                if mtl not in mtls:
                    unknown.add(mtl)
                kd = (0.12, 0.12, 0.12) if 'fillet weld' in group.lower() else base_color(mtl, kind, mtls.get(mtl, (0.7, 0.7, 0.7)))
                col = [round(min(max(c, 0.0), 1.0) * 255) for c in kd] + [255]       # sRGB bytes; the shader linearises
                pbr = [round(metal * 255), round(rough * 255), 255 if kind == 'paint' else 0, 255]
                for v in tris:
                    w = remap.get(v)
                    if w is None:
                        w = remap[v] = len(P) // 3
                        P.extend(((pos[3 * v] + shift[0]) * scale, (pos[3 * v + 1] + shift[1]) * scale, (pos[3 * v + 2] + shift[2]) * scale))
                        N.extend((round(nor[3 * v] * 32767), round(nor[3 * v + 1] * 32767), round(nor[3 * v + 2] * 32767), 0))
                        bx = boxes[roots[v]]
                        # assembly centre is the origin in x/z and half height in y
                        E.extend((((bx[0] + bx[3]) / 2 + shift[0]) * scale,
                                  ((bx[1] + bx[4]) / 2 + shift[1] - (hi[1] - lo[1]) / 2) * scale,
                                  ((bx[2] + bx[5]) / 2 + shift[2]) * scale))
                        D.append(pid[roots[v]])
                        C.extend(col); M.extend(pbr)
                        if not glass and (label, roots[v]) in outer:
                            M[-2] = 255
                    I.append(w)
            if not I:
                continue
            xs, ys, zs = P[0::3], P[1::3], P[2::3]
            count = len(P) // 3
            attr = {'POSITION': add(P, 34962, 5126, count, 'VEC3', {'min': [min(xs), min(ys), min(zs)], 'max': [max(xs), max(ys), max(zs)]}),
                    'NORMAL': add(N, 34962, 5122, count, 'VEC4', {'normalized': True}),   # viewer-only: 4 shorts keep 4-byte alignment
                    '_EXPLODE': add(E, 34962, 5126, count, 'VEC3'),
                    '_PIECE': add(D, 34962, 5126, count, 'SCALAR'),
                    '_BASECOLOR': add(C, 34962, 5121, count, 'VEC4', {'normalized': True}),
                    '_PBR': add(M, 34962, 5121, count, 'VEC4', {'normalized': True})}
            indices = add(I, 34963, 5125, len(I), 'SCALAR')
            name = label + (' (glass)' if glass else '')
            meshes.append({'name': name, 'primitives': [{'attributes': attr, 'indices': indices}]})
            nodes.append({'name': name, 'mesh': len(meshes) - 1})
            print(f'  mesh {name}: {count:,} verts, {len(I)//3:,} tris')
    if unknown:
        print('materials missing from MTL:', sorted(unknown)[:10])

    gltf = {'asset': {'version': '2.0', 'generator': 'convert_assembly_to_glb.py'}, 'scene': 0,
            'scenes': [{'nodes': list(range(len(nodes)))}], 'nodes': nodes, 'meshes': meshes,
            'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': offset}]}
    js = json.dumps(gltf, separators=(',', ':')).encode()
    js += b' ' * ((-len(js)) % 4)
    os.makedirs(os.path.dirname(out_path) or '.', exist_ok=True)
    with open(out_path, 'wb') as fh:
        fh.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + offset))
        fh.write(struct.pack('<II', len(js), 0x4E4F534A)); fh.write(js)
        fh.write(struct.pack('<II', offset, 0x004E4942))
        for b in bin_parts:
            fh.write(b)
    size = [(hi[a] - lo[a]) * scale for a in range(3)]
    print(f'pieces total {piece_offset:,}; size {size[0]:.3f} x {size[1]:.3f} x {size[2]:.3f} m; wrote {out_path} '
          f'({os.path.getsize(out_path)/1e6:.1f} MB) in {time.time()-t0:.1f}s')


if __name__ == '__main__':
    main(sys.argv[1:])
