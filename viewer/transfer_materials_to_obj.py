#!/usr/bin/env python3
"""Build a viewer GLB for an OBJ with no materials by borrowing them from sibling models.

  python3 transfer_materials_to_obj.py source.obj out.glb reference1.glb [reference2.glb ...]

Pieces (connected components) and their ids are kept exactly as convert_obj_to_glb.py numbered them, so existing
saved views still apply. Each piece takes its finish from, in order:
  1. a reference piece at the same place with the same size (first reference file only)
  2. a reference piece of the same shape anywhere (any reference file)
  3. a rule based on size (long parts are painted frame and panels, small parts are steel hardware)
The OBJ's own normals are kept, so hard edges shade correctly.
"""
import collections, json, os, re, struct, sys, time
from array import array

POS_TOL, SHAPE_TOL = 0.008, 0.003
PAINT = ((31, 31, 31), (0, 140, 255))          # sRGB colour; metal, rough, paint flag
STEEL = ((158, 158, 163), (230, 102, 0))
GLASS = ((255, 255, 255), (0, 20, 0))


def read_glb(path):
    """-> list of reference pieces: bbox, dominant (rgb, pbr), glass flag"""
    with open(path, 'rb') as f:
        f.read(12); jl, _ = struct.unpack('<II', f.read(8)); g = json.loads(f.read(jl)); bl, _ = struct.unpack('<II', f.read(8)); b = f.read(bl)

    def acc(i, tc):
        a = g['accessors'][i]; bv = g['bufferViews'][a['bufferView']]
        r = array(tc); r.frombytes(b[bv['byteOffset']:bv['byteOffset'] + bv['byteLength']]); return r
    P = {}
    for m in g['meshes']:
        pr = m['primitives'][0]['attributes']; glass = m['name'].endswith('(glass)')
        pos, pc, col, pbr = acc(pr['POSITION'], 'f'), acc(pr['_PIECE'], 'f'), acc(pr['_BASECOLOR'], 'B'), acc(pr['_PBR'], 'B')
        for v in range(len(pc)):
            i = int(pc[v]); q = P.get(i)
            if q is None:
                q = P[i] = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9, collections.Counter(), glass]
            for k in range(3):
                c = pos[3 * v + k]
                if c < q[k]: q[k] = c
                if c > q[k + 3]: q[k + 3] = c
            q[6][(col[4 * v], col[4 * v + 1], col[4 * v + 2], pbr[4 * v], pbr[4 * v + 1], pbr[4 * v + 2])] += 1
    out = []
    for q in P.values():
        k = q[6].most_common(1)[0][0]
        out.append((q[:6], (k[:3], k[3:]), q[7]))
    return out


def shape_key(d):
    return tuple(round(x / (SHAPE_TOL * 2)) for x in sorted(d))


def main(src, out_path, refs):
    t0 = time.time()
    pos, nor, objects, cur = array('f'), array('f'), [], None
    with open(src, 'rb') as fh:
        for line in fh:
            h = line[:2]
            if h == b'v ':
                p = line.split(); pos.append(float(p[1])); pos.append(float(p[2])); pos.append(float(p[3]))
            elif h == b'vn':
                p = line.split(); nor.append(float(p[1])); nor.append(float(p[2])); nor.append(float(p[3]))
            elif h == b'f ':
                if cur is None:
                    cur = ['default', array('I'), array('I')]; objects.append(cur)
                nv, nn = len(pos) // 3, len(nor) // 3
                vs, ns = [], []
                for tok in line.split()[1:]:
                    a = tok.split(b'/')
                    i = int(a[0]); j = int(a[2])
                    vs.append(i - 1 if i > 0 else nv + i); ns.append(j - 1 if j > 0 else nn + j)
                for k in range(1, len(vs) - 1):
                    cur[1].extend((vs[0], vs[k], vs[k + 1])); cur[2].extend((ns[0], ns[k], ns[k + 1]))
            elif h in (b'o ', b'g '):
                name = line[2:].strip().decode('utf-8', 'replace') or 'object'
                if cur is not None and len(cur[1]) == 0:
                    cur[0] = name
                else:
                    cur = [name, array('I'), array('I')]; objects.append(cur)
    objects = [o for o in objects if len(o[1])]
    print(f'parsed {len(pos)//3:,} verts, {sum(len(o[1]) for o in objects)//3:,} tris ({time.time()-t0:.1f}s)')

    reference = [read_glb(r) for r in refs]
    print('reference pieces:', [len(r) for r in reference])
    near, shapes = collections.defaultdict(list), collections.defaultdict(collections.Counter)
    for b, mat, glass in reference[0]:
        near[tuple(round((b[k] + b[k + 3]) / 2 / 0.02) for k in range(3))].append((b, mat, glass))
    for ref in reference:
        for b, mat, glass in ref:
            shapes[shape_key([b[k + 3] - b[k] for k in range(3)])][(mat, glass)] += 1

    gx, gy, gz = pos[0::3], pos[1::3], pos[2::3]
    lo, hi = (min(gx), min(gy), min(gz)), (max(gx), max(gy), max(gz))
    center = tuple((lo[k] + hi[k]) / 2 for k in range(3))
    max_dim, margin = max(hi[k] - lo[k] for k in range(3)), 0.035 * max(hi[k] - lo[k] for k in range(3))
    dx = -center[0]                                                            # reference models are centred on x

    def assign(b, door):
        d = [b[k + 3] - b[k] for k in range(3)]
        c = [(b[0] + b[3]) / 2 + dx, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2]
        ck = tuple(round(v / 0.02) for v in c)
        best, err = None, POS_TOL
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                for k in (-1, 0, 1):
                    for rb, mat, glass in near.get((ck[0] + i, ck[1] + j, ck[2] + k), ()):
                        e = max(abs(rb[0] - b[0] - dx), abs(rb[3] - b[3] - dx), abs(rb[1] - b[1]), abs(rb[4] - b[4]), abs(rb[2] - b[2]), abs(rb[5] - b[5]))
                        if e < err:
                            best, err = (mat, glass), e
        if best:
            return best[0], best[1], 'position'
        hit = shapes.get(shape_key(d))
        if hit:
            (mat, glass), _ = hit.most_common(1)[0]
            return mat, glass, 'shape'
        r = sorted(d)
        if door and r[0] < 0.006 and r[1] > 0.15:                              # pane-thin sheet in a door: a window
            return GLASS, True, 'rule'
        if r[2] > 0.3:                                                         # long parts: frame members and panels
            return PAINT, False, 'rule'
        return STEEL, False, 'rule'

    # one vertex per (position, normal) pair; pieces and ids exactly as before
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

    piece_offset, stats, tally = 0, collections.Counter(), collections.Counter()
    unmatched = []
    for name, ia, na in objects:
        vlo, vhi = min(ia), max(ia)
        n = vhi - vlo + 1
        par = list(range(n))

        def find(x):
            r = x
            while par[r] != r:
                r = par[r]
            while par[x] != r:
                par[x], x = r, par[x]
            return r

        for i in range(0, len(ia), 3):
            a = find(ia[i] - vlo)
            for v in (ia[i + 1] - vlo, ia[i + 2] - vlo):
                c = find(v)
                if c != a:
                    par[c] = a
        boxes, pid = {}, {}
        roots = [find(v) for v in range(n)]
        for v in range(n):
            r = roots[v]
            if r not in pid:
                pid[r] = piece_offset + len(pid)
            x, y, z = pos[3 * (v + vlo)], pos[3 * (v + vlo) + 1], pos[3 * (v + vlo) + 2]
            b = boxes.get(r)
            if b is None:
                boxes[r] = [x, y, z, x, y, z]
            else:
                for k, c in enumerate((x, y, z)):
                    if c < b[k]: b[k] = c
                    if c > b[k + 3]: b[k + 3] = c
        piece_offset += len(pid)
        verts_in = collections.Counter(roots)
        info = {}
        for r, b in boxes.items():
            mat, glass, how = assign(b, name != objects[-1][0] and verts_in[r] < 300)   # panes are simple; perforated vents are not
            d = [b[k + 3] - b[k] for k in range(3)]
            rest, thin = sorted(d), d.index(min(d))
            outer = not glass and rest[2] >= 0.12 * max_dim and rest[1] >= 0.06 * max_dim and rest[0] <= 0.04 * max_dim and \
                ((b[thin] - lo[thin] < margin and thin != 1) or hi[thin] - b[thin + 3] < margin)
            info[r] = (mat, glass, outer)
            stats[how] += 1; tally[how] += verts_in[r]
            if how == 'rule':
                unmatched.append((round(max(d), 3), [round(x, 3) for x in d], name))

        for want_glass in (False, True):
            remap, P, N, E, D, C, M, I = {}, array('f'), array('h'), array('f'), array('f'), array('B'), array('B'), array('I')
            for t in range(0, len(ia), 3):
                r = roots[ia[t] - vlo]
                mat, glass, outer = info[r]
                if glass != want_glass:
                    continue
                for c in range(3):
                    v, nv = ia[t + c], na[t + c]
                    key = (v << 26) | nv
                    w = remap.get(key)
                    if w is None:
                        w = remap[key] = len(P) // 3
                        P.extend(pos[3 * v:3 * v + 3])
                        N.extend((round(nor[3 * nv] * 32767), round(nor[3 * nv + 1] * 32767), round(nor[3 * nv + 2] * 32767), 0))
                        b = boxes[r]
                        E.extend(((b[0] + b[3]) / 2 - center[0], (b[1] + b[4]) / 2 - center[1], (b[2] + b[5]) / 2 - center[2]))
                        D.append(pid[r])
                        C.extend(mat[0] + (255,))
                        M.extend((mat[1][0], mat[1][1], 255 if outer else mat[1][2], 255))
                    I.append(w)
            if not I:
                continue
            count = len(P) // 3
            xs, ys, zs = P[0::3], P[1::3], P[2::3]
            attr = {'POSITION': add(P, 34962, 5126, count, 'VEC3', {'min': [min(xs), min(ys), min(zs)], 'max': [max(xs), max(ys), max(zs)]}),
                    'NORMAL': add(N, 34962, 5122, count, 'VEC4', {'normalized': True}),
                    '_EXPLODE': add(E, 34962, 5126, count, 'VEC3'),
                    '_PIECE': add(D, 34962, 5126, count, 'SCALAR'),
                    '_BASECOLOR': add(C, 34962, 5121, count, 'VEC4', {'normalized': True}),
                    '_PBR': add(M, 34962, 5121, count, 'VEC4', {'normalized': True})}
            idx = add(I, 34963, 5125, len(I), 'SCALAR')
            nm = name + (' (glass)' if want_glass else '')
            meshes.append({'name': nm, 'primitives': [{'attributes': attr, 'indices': idx}]})
            nodes.append({'name': nm, 'mesh': len(meshes) - 1})
            print(f'  mesh {nm}: {count:,} verts, {len(I)//3:,} tris')

    gltf = {'asset': {'version': '2.0', 'generator': 'transfer_materials_to_obj.py'}, 'scene': 0,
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
    total = sum(tally.values())
    print('pieces matched:', dict(stats), '| by vertices:', {k: f'{100*v/total:.1f}%' for k, v in tally.items()})
    print('largest pieces left to the size rule:')
    for u in sorted(unmatched, reverse=True)[:12]:
        print('   ', u)
    print(f'wrote {out_path} ({os.path.getsize(out_path)/1e6:.1f} MB) in {time.time()-t0:.1f}s')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
