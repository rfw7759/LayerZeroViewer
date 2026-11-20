// UI + live preview. The heavy lifting happens in worker.js; the preview loads the produced GLB
// through the same GLTFLoader + MeshoptDecoder stack the viewers use, with a minimal version of
// the viewer's shader (baked _BASECOLOR/_PBR per vertex, _EXPLODE slider).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (id) => document.getElementById(id);

// ---------- three.js preview ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#1b1d22');
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(renderer), 0.04).texture;
const key = new THREE.DirectionalLight(0xffffff, 1.6);
key.position.set(-3, 5, -4);
scene.add(key, new THREE.HemisphereLight(0xffffff, 0x444455, 0.5));

const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 100);
camera.position.set(2, 1.6, 2.5);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

const uniforms = { uExplode: { value: 0 } };
const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, metalness: 0, roughness: 0.5 });
material.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>
attribute vec4 _basecolor; attribute vec4 _pbr; attribute vec3 _explode;
uniform float uExplode; varying vec3 vBase; varying vec3 vPbr;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
vBase = pow(_basecolor.rgb, vec3(2.2)); vPbr = _pbr.xyz;
transformed += _explode * uExplode;`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vBase; varying vec3 vPbr;')
    .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = vBase;')
    .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vPbr.x;')
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vPbr.y;');
};
const glassMaterial = new THREE.MeshStandardMaterial({ color: '#ffffff', metalness: 0, roughness: 0.08,
  side: THREE.DoubleSide, transparent: true, opacity: 0.25, depthWrite: false });
glassMaterial.onBeforeCompile = (sh) => {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec3 _explode; uniform float uExplode;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += _explode * uExplode;');
};

const root = new THREE.Group();
scene.add(root);
// debug handle for the console
window.__preview = { scene, root, camera, renderer, uniforms };

(function loop() {
  requestAnimationFrame(loop);
  controls.update();
  renderer.render(scene, camera);
})();
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

function showGlb(buffer) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.parse(buffer.slice(0), '', (gltf) => {
    root.clear();
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      o.material = o.name.includes('(glass)') || o.name.includes('_(glass)') ? glassMaterial : material;
      o.frustumCulled = false;
    });
    root.add(gltf.scene);
    const box = new THREE.Box3().setFromObject(root);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    controls.target.copy(sphere.center);
    camera.position.copy(sphere.center).add(new THREE.Vector3(1, 0.6, 1).normalize().multiplyScalar(sphere.radius * 2.6));
    camera.near = sphere.radius / 100; camera.far = sphere.radius * 100;
    camera.updateProjectionMatrix();
  }, (err) => log('Preview failed: ' + err.message));
}

// ---------- file handling ----------
let objFile = null, mtlFile = null;
function takeFiles(list) {
  for (const f of list) {
    const n = f.name.toLowerCase();
    if (n.endsWith('.obj')) objFile = f;
    else if (n.endsWith('.mtl')) mtlFile = f;
  }
  const drop = $('drop');
  drop.querySelector('strong').textContent = objFile ? objFile.name + ` (${(objFile.size / 1e6).toFixed(1)} MB)` : 'Drop an .obj here';
  drop.querySelector('span').textContent = objFile
    ? (mtlFile ? '+ ' + mtlFile.name : 'no .mtl — size rules will pick finishes')
    : '…with its .mtl alongside, if it has one';
  drop.classList.toggle('armed', !!objFile);
  $('run').disabled = !objFile;
  if (objFile) $('stage').textContent = 'Ready.';
}
$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', (e) => takeFiles(e.target.files));
let depth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); if (++depth === 1) $('dropHint').hidden = false; });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('dropHint').hidden = true; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault(); depth = 0; $('dropHint').hidden = true;
  takeFiles(e.dataTransfer.files);
});

// ---------- options ----------
$('ratio').addEventListener('input', () => ($('ratioVal').textContent = $('ratio').value + '%'));
$('error').addEventListener('input', () => ($('errorVal').textContent = (+$('error').value).toFixed(1) + '%'));
$('explode').addEventListener('input', () => {
  uniforms.uExplode.value = +$('explode').value;
  $('explodeVal').textContent = (+$('explode').value).toFixed(2);
});

// ---------- run ----------
const logEl = $('log');
function log(text) { logEl.textContent += text + '\n'; logEl.scrollTop = logEl.scrollHeight; }
const fmtM = (n) => n >= 1e6 ? (n / 1e6).toFixed(2) + ' M' : n.toLocaleString();
let worker = null, lastGlb = null, lastBin = null, baseName = 'model';

$('run').addEventListener('click', async () => {
  if (!objFile) return;
  $('run').disabled = true;
  $('results').hidden = true;
  logEl.textContent = '';
  baseName = objFile.name.replace(/\.obj$/i, '');
  const opts = {
    scale: +$('scale').value || 1,
    ratio: +$('ratio').value / 100,
    error: +$('error').value / 100,
    split: $('split').value,
  };
  const mtlText = mtlFile ? await mtlFile.text() : null;

  if (worker) worker.terminate();
  worker = new Worker('./worker.js', { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') {
      $('stage').textContent = m.stage;
      if (m.frac != null) $('fill').style.width = (m.frac * 100).toFixed(1) + '%';
    } else if (m.type === 'log') log(m.text);
    else if (m.type === 'error') {
      $('stage').textContent = 'Error: ' + m.message;
      $('fill').style.width = '0%';
      $('run').disabled = false;
    } else if (m.type === 'done') {
      lastGlb = m.glb; lastBin = m.piecesBin;
      const s = m.stats;
      $('fill').style.width = '100%';
      $('stage').textContent = 'Done.';
      $('sIn').textContent = (s.inBytes / 1e6).toFixed(1) + ' MB';
      $('sOut').textContent = (s.outBytes / 1e6).toFixed(2) + ' MB';
      $('vIn').textContent = fmtM(s.inVerts); $('vOut').textContent = fmtM(s.outVerts);
      $('tIn').textContent = fmtM(s.inTris); $('tOut').textContent = fmtM(s.outTris);
      $('pieces').textContent = s.pieces.toLocaleString();
      $('results').hidden = false;
      $('run').disabled = false;
      showGlb(lastGlb);
    }
  };
  worker.onerror = (e) => {
    $('stage').textContent = 'Worker error: ' + e.message;
    $('run').disabled = false;
  };
  worker.postMessage({ objFile, mtlText, opts });
});

function download(buffer, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buffer], { type: 'application/octet-stream' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('dlGlb').addEventListener('click', () => lastGlb && download(lastGlb, baseName + '-web.glb'));
$('dlBin').addEventListener('click', () => lastBin && download(lastBin, baseName + '-web.pieces.bin'));
