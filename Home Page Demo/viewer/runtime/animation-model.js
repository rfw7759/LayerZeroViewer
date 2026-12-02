import * as THREE from './vendor/three.module.js';
import { animationDefaults, validateAnimationPose } from './look-settings.js';

const axes = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
export function explodeMask(direction) {
  return new THREE.Vector3(...({ all: [1, 1, 1], xz: [1, 0, 1], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[direction]));
}
export function sectionRemoves(box, bounds, pose) {
  if (!pose.section) return false;
  const k = pose.secAxis, cut = THREE.MathUtils.lerp(bounds.min[k], bounds.max[k], pose.secPos);
  const lo = box.min[k], hi = box.max[k];
  const value = pose.secMode === 'center' ? (lo + hi) / 2
    : pose.secMode === 'any' ? (pose.secFlip ? lo : hi) : (pose.secFlip ? hi : lo);
  return pose.secFlip ? value < cut : value > cut;
}
export function interpolateSection(from, to, t, pose) {
  const mix = THREE.MathUtils.lerp, ease = (t) => t * t * (3 - 2 * t), full = (state) => state.secFlip ? 0 : 1;
  let state = to, position = mix(from.secPos, to.secPos, t), enabled = to.section;
  if (from.section && (!to.section || from.secAxis !== to.secAxis || from.secFlip !== to.secFlip)) {
    if (!to.section || t < 0.5) {
      state = from; enabled = t < 1;
      position = mix(from.secPos, full(from), ease(to.section ? t * 2 : t));
    } else position = mix(full(to), to.secPos, ease((t - 0.5) * 2));
  } else if (!from.section && to.section) position = mix(full(to), to.secPos, t);
  Object.assign(pose, { section: enabled, secAxis: state.secAxis, secFlip: state.secFlip, secMode: state.secMode, secPos: position });
}
export function interpolateCamera(from, to, t) {
  const mix = THREE.MathUtils.lerp;
  const target0 = new THREE.Vector3(from.targetX, from.targetY, from.targetZ), target1 = new THREE.Vector3(to.targetX, to.targetY, to.targetZ);
  const offset0 = new THREE.Vector3(from.cameraX, from.cameraY, from.cameraZ).sub(target0);
  const offset1 = new THREE.Vector3(to.cameraX, to.cameraY, to.cameraZ).sub(target1);
  const radius = mix(offset0.length(), offset1.length(), t);
  const turn = new THREE.Quaternion().setFromUnitVectors(offset0.normalize(), offset1.normalize());
  const direction = offset0.applyQuaternion(new THREE.Quaternion().slerp(turn, t));
  const target = target0.lerp(target1, t), position = direction.multiplyScalar(radius).add(target);
  return { cameraSaved: true, cameraFov: mix(from.cameraFov, to.cameraFov, t),
    cameraX: position.x, cameraY: position.y, cameraZ: position.z,
    targetX: target.x, targetY: target.y, targetZ: target.z,
    cameraAutoClip: t === 1 ? to.cameraAutoClip : false,
    cameraNear: mix(from.cameraNear, to.cameraNear, t), cameraFar: mix(from.cameraFar, to.cameraFar, t) };
}

export function createModelAnimation(root, bakedUniforms) {
  let nodes = [], meshes = [], panels = [], assemblies = [], byObject = new Map(), byPath = new Map();
  let pose = { ...animationDefaults, doors: [] }, manual = new Map(), hasBakedExplode = false;
  const bounds = new THREE.Box3(), center = new THREE.Vector3(), size = new THREE.Vector3();
  const scratchBox = new THREE.Box3(), liveBounds = new THREE.Box3();
  const matrix = new THREE.Matrix4(), inverse = new THREE.Matrix4(), rotation = new THREE.Matrix4();
  const delta = new THREE.Vector3(), mask = new THREE.Vector3(), quaternion = new THREE.Quaternion();
  const doorQuaternion = new THREE.Quaternion();
  function restore() {
    for (const entry of nodes) {
      const object = entry.object;
      object.matrixAutoUpdate = entry.auto;
      object.position.copy(entry.position); object.quaternion.copy(entry.quaternion); object.scale.copy(entry.scale);
      object.matrix.copy(entry.matrix);
      object.visible = manual.get(object);
    }
    root.updateMatrixWorld(true);
  }
  function setWorld(entry, world) {
    const object = entry.object;
    object.parent.updateWorldMatrix(true, false);
    inverse.copy(object.parent.matrixWorld).invert();
    object.matrix.copy(inverse.multiply(world));
    object.matrixAutoUpdate = false;
    object.updateWorldMatrix(false, false);
  }
  function active() {
    return pose.explode !== 0 || pose.breakdown !== 0 || pose.bdSide !== 0 || pose.bdLift !== 0
      || pose.bdRow !== 0 || pose.section || pose.doors.some((door) => door.angle !== 0);
  }
  function rowLayout() {
    const columns = assemblies.map((entry, index) => {
      const side = index < Math.floor(assemblies.length / 2) ? -1 : index > Math.floor(assemblies.length / 2) ? 1 : 0;
      const yaw = THREE.MathUtils.degToRad(side ? side * pose.bdRowFan : pose.bdRowCore);
      const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
      return { entry, yaw, half: (c * entry.width + s * entry.depth) / 2, x: 0, z: 0, side };
    });
    const core = Math.floor(columns.length / 2), gap = Math.max(size.x * 0.04, 0.001) * pose.bdRowGap / 100;
    for (const direction of [-1, 1]) {
      for (let i = core + direction; i >= 0 && i < columns.length; i += direction) {
        const current = columns[i], previous = columns[i - direction];
        current.x = previous.x + direction * (previous.half + current.half + gap);
        // Tucked wings move back as they move inward, keeping a visible separation.
        current.x -= direction * pose.bdRowWings / 100 * Math.min(current.half, previous.half);
        current.z = pose.bdRowWings / 100 * (current.entry.depth + previous.entry.depth + gap);
      }
    }
    return columns;
  }
  function apply(next) {
    const wasActive = active();
    pose = validateAnimationPose(next);
    if (wasActive || active()) restore();
    mask.copy(explodeMask(pose.explodeDir));
    bakedUniforms.uExplode.value = hasBakedExplode ? pose.explode : 0;
    bakedUniforms.uExplodeMask.value.copy(mask);
    if (active()) {
      for (const entry of nodes) entry.object.matrixAutoUpdate = false;
      for (const door of pose.doors) {
        const entry = byPath.get(door.path);
        if (!entry || !panels.includes(entry)) continue;
        if (door.angle === 0) continue;
        quaternion.setFromAxisAngle(axes[door.axis], THREE.MathUtils.degToRad(door.angle) * (door.reverse ? -1 : 1));
        entry.object.matrix.compose(entry.position, doorQuaternion.copy(entry.quaternion).multiply(quaternion), entry.scale);
      }
      root.updateMatrixWorld(true);
      const columns = rowLayout();
      for (const [index, entry] of assemblies.entries()) {
        const column = columns[index], depthRank = entry.depthRank;
        const span = Math.max(size.z, size.x * 0.65, 0.001);
        delta.set((entry.center.x - center.x) * pose.bdSide, entry.lift * pose.bdLift, depthRank * span * pose.breakdown);
        delta.lerp(entry.rowOffset.set(center.x + column.x - entry.center.x, size.y * 0.13, center.z + column.z - entry.center.z), pose.bdRow);
        matrix.makeTranslation(delta.x + entry.center.x, delta.y + entry.center.y, delta.z + entry.center.z)
          .multiply(rotation.makeRotationY(column.yaw * pose.bdRow))
          .multiply(entry.fromCenter).multiply(entry.object.matrixWorld);
        setWorld(entry, matrix);
      }
      root.updateMatrixWorld(true);
      for (const entry of meshes) entry.beforeExplode.copy(entry.object.matrixWorld);
      for (const entry of meshes) {
        if (entry.baked || entry.object.isSkinnedMesh) continue;
        delta.copy(entry.center).sub(center).multiply(mask).multiplyScalar(pose.explode);
        matrix.makeTranslation(delta.x, delta.y, delta.z).multiply(entry.beforeExplode);
        setWorld(entry, matrix);
      }
      root.updateMatrixWorld(true);
    }
    for (const entry of nodes) entry.object.visible = manual.get(entry.object);
    for (const entry of meshes) entry.object.visible = manual.get(entry.object) && !sectionRemoves(entry.box, bounds, pose);
    return active();
  }
  return {
    setModel(object) {
      nodes = []; meshes = []; panels = []; assemblies = []; byObject = new Map(); byPath = new Map(); manual = new Map();
      hasBakedExplode = false; bounds.makeEmpty();
      object.updateMatrixWorld(true);
      const visit = (node, path) => {
        const entry = { object: node, path, auto: node.matrixAutoUpdate, matrix: node.matrix.clone(),
          position: node.position.clone(), quaternion: node.quaternion.clone(), scale: node.scale.clone(),
          originalVisible: node.visible, box: new THREE.Box3(), center: new THREE.Vector3() };
        nodes.push(entry); byObject.set(node, entry); byPath.set(path, entry); manual.set(node, node.visible);
        if (node.isMesh) {
          if (node.isSkinnedMesh || node.isInstancedMesh) { node.computeBoundingBox(); entry.geometryBox = node.boundingBox.clone(); }
          else { node.geometry.computeBoundingBox(); entry.geometryBox = node.geometry.boundingBox.clone(); }
          entry.box.copy(entry.geometryBox).applyMatrix4(node.matrixWorld); entry.box.getCenter(entry.center);
          entry.beforeExplode = new THREE.Matrix4();
          entry.baked = !!node.geometry.attributes._explode;
          if (entry.baked) {
            hasBakedExplode = true;
            entry.explodeBox = new THREE.Box3().setFromBufferAttribute(node.geometry.attributes._explode);
          }
          meshes.push(entry); bounds.union(entry.box);
        }
        node.children.forEach((child, i) => visit(child, path + '/' + i));
      };
      visit(object, '0');
      bounds.getCenter(center); bounds.getSize(size);
      // Panel children retain their imported hinge pivots; never infer hinges from mesh bounds.
      for (const entry of nodes) if (/^panels(?:_\d+)*$/i.test(entry.object.name)) {
        for (const child of entry.object.children) {
          const panel = byObject.get(child);
          if (meshes.some((mesh) => mesh.object === child || isDescendant(mesh.object, child))) panels.push(panel);
        }
      }
      let container = object;
      while (container.children.length === 1 && !container.children[0].isMesh && !/^panels(?:_\d+)*$/i.test(container.children[0].name)) container = container.children[0];
      let candidates = container.children.flatMap((child) => /^panels(?:_\d+)*$/i.test(child.name) ? child.children : [child]);
      for (const mesh of meshes.filter((entry) => entry.object.isSkinnedMesh)) {
        let assembly = mesh.object;
        while (assembly.parent && !mesh.object.skeleton.bones.every((bone) => bone === assembly || isDescendant(bone, assembly))) assembly = assembly.parent;
        if (!candidates.some((candidate) => candidate === assembly || isDescendant(assembly, candidate))) {
          candidates = candidates.filter((candidate) => !isDescendant(candidate, assembly));
          candidates.push(assembly);
        }
      }
      for (const child of candidates) {
        const entry = { ...byObject.get(child), box: new THREE.Box3(), center: new THREE.Vector3() };
        const members = meshes.filter((mesh) => mesh.object === child || isDescendant(mesh.object, child));
        if (!members.length) continue;
        entry.box.makeEmpty();
        for (const member of members) entry.box.union(member.geometryBox.clone().applyMatrix4(member.object.matrixWorld));
        entry.box.getCenter(entry.center);
        entry.width = entry.box.max.x - entry.box.min.x; entry.depth = entry.box.max.z - entry.box.min.z;
        entry.lift = entry.box.min.y > bounds.min.y + size.y * 0.955 ? size.y * 0.56
          : entry.box.max.y > bounds.min.y + size.y * 0.09 ? size.y * 0.35 : 0;
        entry.rowOffset = new THREE.Vector3();
        entry.fromCenter = new THREE.Matrix4().makeTranslation(-entry.center.x, -entry.center.y, -entry.center.z);
        assemblies.push(entry);
      }
      assemblies.sort((a, b) => a.center.x - b.center.x || a.path.localeCompare(b.path));
      const depthOrder = [...assemblies].sort((a, b) => a.center.z - b.center.z || a.path.localeCompare(b.path));
      for (const entry of assemblies) entry.depthRank = panels.some((panel) => panel.object === entry.object) ? -1.9
        : /rear|back|shell/i.test(entry.object.name) ? 1.15
        : depthOrder.length > 1 ? (depthOrder.indexOf(entry) / (depthOrder.length - 1) - 0.5) * 1.6 : 0;
      pose = { ...animationDefaults, doors: panels.map((entry) => ({ path: entry.path, angle: 0, axis: 'y', reverse: false })) };
      apply(pose);
    },
    apply, get pose() { return structuredClone(pose); },
    get panels() { return panels.map((entry) => ({ path: entry.path, name: entry.object.name || 'Panel' })); },
    get assemblyCount() { return assemblies.length; },
    get hasBakedExplode() { return hasBakedExplode; },
    get skinnedCount() { return meshes.filter((entry) => entry.object.isSkinnedMesh).length; },
    get loaded() { return meshes.length > 0; },
    get active() { return active(); },
    getBounds() {
      root.updateMatrixWorld(true);
      liveBounds.makeEmpty();
      for (const entry of meshes) {
        let visible = true;
        for (let node = entry.object; node && node !== root; node = node.parent) if (!node.visible) { visible = false; break; }
        if (!visible) continue;
        scratchBox.copy(entry.geometryBox);
        if (entry.baked) {
          delta.copy(entry.explodeBox.min).multiply(mask).multiplyScalar(pose.explode); scratchBox.min.add(delta);
          delta.copy(entry.explodeBox.max).multiply(mask).multiplyScalar(pose.explode); scratchBox.max.add(delta);
        }
        liveBounds.union(scratchBox.applyMatrix4(entry.object.matrixWorld));
      }
      return liveBounds;
    },
    isVisible(object) { return manual.get(object) ?? object.visible; },
    toggleVisibility(object) { manual.set(object, !this.isVisible(object)); apply(pose); },
    hidden() { return nodes.filter((entry) => !manual.get(entry.object)).map((entry) => entry.path); },
    setHidden(paths) {
      const missing = paths.filter((path) => !byPath.has(path));
      const hidden = new Set(paths);
      for (const entry of nodes) manual.set(entry.object, !hidden.has(entry.path));
      apply(pose);
      return missing;
    },
  };
}
function isDescendant(object, parent) {
  for (let node = object.parent; node; node = node.parent) if (node === parent) return true;
  return false;
}
