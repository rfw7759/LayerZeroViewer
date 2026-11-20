#!/usr/bin/env python3
"""Convert a (large) OBJ to a compact GLB: positions + uint32 indices, one mesh per `o` object.
Normals/UVs are dropped (the viewer computes normals). Pure stdlib, no numpy needed.

usage: python3 convert_obj_to_glb.py input.obj output.glb
"""
import sys, struct, json, time
from array import array


def explode_vectors(p, idx, center, id_offset=0):
    """Per-vertex vector = (bbox center of the vertex's connected piece) - model center.
    Also returns a per-vertex global piece id (stable: ordered by first vertex)."""
    n = len(p) // 3
    par = list(range(n))

    def find(x):
        r = x
        while par[r] != r:
            r = par[r]
        while par[x] != r:
            par[x], x = r, par[x]
        return r

    for i in range(0, len(idx), 3):
        a = find(idx[i])
        for v in (idx[i + 1], idx[i + 2]):
            c = find(v)
            if c != a:
                par[c] = a
    boxes = {}
    roots = [0] * n
    for v in range(n):
        r = find(v); roots[v] = r
        x, y, z = p[v * 3], p[v * 3 + 1], p[v * 3 + 2]
        b = boxes.get(r)
        if b is None:
            boxes[r] = [x, y, z, x, y, z]
        else:
            if x < b[0]: b[0] = x
            if y < b[1]: b[1] = y
            if z < b[2]: b[2] = z
            if x > b[3]: b[3] = x
            if y > b[4]: b[4] = y
            if z > b[5]: b[5] = z
    vec = {r: ((b[0] + b[3]) / 2 - center[0], (b[1] + b[4]) / 2 - center[1], (b[2] + b[5]) / 2 - center[2])
           for r, b in boxes.items()}
    out = array('f')
    ids = array('f')
    pid = {}
    for v in range(n):
        r = roots[v]
        out.extend(vec[r])
        if r not in pid:
            pid[r] = id_offset + len(pid)
        ids.append(pid[r])
    return out, ids, len(boxes)


def main(src, dst):
    t0 = time.time()
    pos = array('f')
    objects = []  # [name, array('I') of 0-based global indices]
    cur = None

    with open(src, 'rb') as fh:
        for line in fh:
            c0 = line[:2]
            if c0 == b'v ':
                p = line.split()
                pos.append(float(p[1])); pos.append(float(p[2])); pos.append(float(p[3]))
            elif c0 == b'f ':
                if cur is None:
                    cur = ['default', array('I')]; objects.append(cur)
                nv = len(pos) // 3
                idx = []
                for tok in line.split()[1:]:
                    i = int(tok.split(b'/', 1)[0])
                    idx.append(i - 1 if i > 0 else nv + i)
                ia = cur[1]
                for k in range(1, len(idx) - 1):  # fan-triangulate
                    ia.append(idx[0]); ia.append(idx[k]); ia.append(idx[k + 1])
            elif c0 in (b'o ', b'g '):
                name = line[2:].strip().decode('utf-8', 'replace') or 'object'
                if cur is not None and len(cur[1]) == 0:
                    cur[0] = name
                else:
                    cur = [name, array('I')]; objects.append(cur)
    objects = [o for o in objects if len(o[1])]
    print(f'parsed {len(pos)//3:,} verts, {sum(len(o[1]) for o in objects)//3:,} tris '
          f'in {len(objects)} objects ({time.time()-t0:.1f}s)')

    bin_parts, buffer_views, accessors, meshes, nodes = [], [], [], [], []
    offset = 0

    def add_view(data, target):
        nonlocal offset
        b = data.tobytes()
        pad = (-len(b)) % 4
        bin_parts.append(b + b'\x00' * pad)
        buffer_views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(b), 'target': target})
        offset += len(b) + pad
        return len(buffer_views) - 1

    # whole-model center (bbox) — the point pieces explode away from
    gx, gy, gz = pos[0::3], pos[1::3], pos[2::3]
    center = ((min(gx) + max(gx)) / 2, (min(gy) + max(gy)) / 2, (min(gz) + max(gz)) / 2)

    piece_offset = 0
    for name, ia in objects:
        lo, hi = min(ia), max(ia)
        local_pos = pos[lo * 3:(hi + 1) * 3]
        local_idx = array('I', (i - lo for i in ia))
        xs, ys, zs = local_pos[0::3], local_pos[1::3], local_pos[2::3]
        explode, piece_ids, ncomp = explode_vectors(local_pos, local_idx, center, piece_offset)
        piece_offset += ncomp
        pv = add_view(local_pos, 34962)
        accessors.append({'bufferView': pv, 'componentType': 5126, 'count': len(local_pos) // 3,
                          'type': 'VEC3', 'min': [min(xs), min(ys), min(zs)], 'max': [max(xs), max(ys), max(zs)]})
        pa = len(accessors) - 1
        ev = add_view(explode, 34962)
        accessors.append({'bufferView': ev, 'componentType': 5126, 'count': len(explode) // 3, 'type': 'VEC3'})
        ea = len(accessors) - 1
        dv = add_view(piece_ids, 34962)
        accessors.append({'bufferView': dv, 'componentType': 5126, 'count': len(piece_ids), 'type': 'SCALAR'})
        da = len(accessors) - 1
        iv = add_view(local_idx, 34963)
        accessors.append({'bufferView': iv, 'componentType': 5125, 'count': len(local_idx), 'type': 'SCALAR'})
        meshes.append({'name': name, 'primitives': [{'attributes': {'POSITION': pa, '_EXPLODE': ea, '_PIECE': da},
                                                     'indices': len(accessors) - 1}]})
        nodes.append({'name': name, 'mesh': len(meshes) - 1})
        print(f'  {name}: {len(local_pos)//3:,} verts, {len(local_idx)//3:,} tris, {ncomp:,} loose pieces')

    gltf = {'asset': {'version': '2.0', 'generator': 'convert_obj_to_glb.py'},
            'scene': 0, 'scenes': [{'nodes': list(range(len(nodes)))}],
            'nodes': nodes, 'meshes': meshes, 'accessors': accessors,
            'bufferViews': buffer_views, 'buffers': [{'byteLength': offset}]}
    jb = json.dumps(gltf, separators=(',', ':')).encode()
    jb += b' ' * ((-len(jb)) % 4)
    total = 12 + 8 + len(jb) + 8 + offset
    with open(dst, 'wb') as out:
        out.write(struct.pack('<III', 0x46546C67, 2, total))
        out.write(struct.pack('<II', len(jb), 0x4E4F534A)); out.write(jb)
        out.write(struct.pack('<II', offset, 0x004E4942))
        for b in bin_parts:
            out.write(b)
    print(f'wrote {dst} ({total/1e6:.1f} MB) in {time.time()-t0:.1f}s')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
