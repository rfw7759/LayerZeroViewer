import * as THREE from './vendor/three.module.js';
import { FBXLoader } from './vendor/addons/loaders/FBXLoader.js';
import { GLTFExporter } from './vendor/addons/exporters/GLTFExporter.js';
import { mergeVertices } from './vendor/addons/utils/BufferGeometryUtils.js';

export async function importFbx(file, log, progress) {
  progress('Reading FBX…', 0);
  const bytes = await file.arrayBuffer();
  progress('Parsing FBX (large files can take several minutes)…', null);
  const originalWarn = console.warn;
  const loaderWarnings = new Set();
  let scene;
  console.warn = (...args) => {
    originalWarn(...args);
    const message = args.map(String).join(' ');
    if (!loaderWarnings.has(message)) {
      loaderWarnings.add(message);
      log('Warning: ' + message);
    }
  };
  try {
    const loader = new FBXLoader();
    loader.ignoreMaterials = true;
    scene = loader.parse(bytes, '');
  } finally {
    console.warn = originalWarn;
  }

  const meshes = [];
  scene.traverse((object) => {
    object.userData = {};
    if (object.isMesh) meshes.push(object);
  });
  if (!meshes.length) throw new Error('No meshes found in the FBX.');
  const placeholder = new THREE.MeshStandardMaterial();
  for (let i = 0; i < meshes.length; i++) {
    const object = meshes[i];
    if (i % 16 === 0) progress(`Preparing FBX mesh ${i + 1} of ${meshes.length}…`, i / meshes.length);
    object.geometry.deleteAttribute('color');
    for (const name of Object.keys(object.geometry.attributes)) {
      if (/^uv\d*$/.test(name) || name === 'tangent') object.geometry.deleteAttribute(name);
    }
    if (!Object.keys(object.geometry.morphAttributes).length) {
      object.geometry = mergeVertices(object.geometry);
    }
    object.material = placeholder;
  }
  log('FBX source materials, vertex colors and textures ignored; using editable group materials.');
  log(`FBX: ${meshes.length.toLocaleString()} meshes, ${scene.animations.length} animations.`);
  progress('Converting FBX to GLB…', null);
  const glb = await new GLTFExporter().parseAsync(scene, {
    binary: true, onlyVisible: false, animations: scene.animations,
  });
  return new File([glb], file.name.replace(/\.fbx$/i, '.glb'), { type: 'model/gltf-binary' });
}
