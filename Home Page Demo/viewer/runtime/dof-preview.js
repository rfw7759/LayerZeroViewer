import * as THREE from './vendor/three.module.js';
import { Pass, FullScreenQuad } from './vendor/addons/postprocessing/Pass.js';

export class DepthOfFieldPass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.depthTarget = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    });
    this.depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, blending: THREE.NoBlending });
    this.uniforms = {
      tColor: { value: null }, tDepth: { value: this.depthTarget.texture },
      cameraNear: { value: camera.near }, cameraFar: { value: camera.far },
      orthographicCamera: { value: false },
      focusDistance: { value: 3 }, focusRange: { value: 0.2 },
      strength: { value: 1 }, maxBlur: { value: 12 }, resolution: { value: new THREE.Vector2(1, 1) },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        #include <packing>
        uniform sampler2D tColor, tDepth;
        uniform float cameraNear, cameraFar, focusDistance, focusRange, strength, maxBlur;
        uniform bool orthographicCamera;
        uniform vec2 resolution;
        varying vec2 vUv;
        void main() {
          float rawDepth = unpackRGBAToDepth(texture2D(tDepth, vUv));
          float depth = orthographicCamera ? -orthographicDepthToViewZ(rawDepth, cameraNear, cameraFar)
            : -perspectiveDepthToViewZ(rawDepth, cameraNear, cameraFar);
          float defocus = max(0.0, abs(depth - focusDistance) - focusRange) / max(depth, focusDistance);
          float radius = clamp(defocus * strength, 0.0, 1.0) * maxBlur;
          vec4 center = texture2D(tColor, vUv);
          vec4 color = center;
          for (int i = 0; i < 32; i++) {
            float angle = float(i) * 2.39996323;
            vec2 offset = vec2(cos(angle), sin(angle)) * sqrt((float(i) + 0.5) / 32.0) * radius / resolution;
            color += texture2D(tColor, clamp(vUv + offset, vec2(0.0), vec2(1.0)));
          }
          gl_FragColor = radius < 0.01 ? center : color / 33.0;
        }`,
    });
    this.quad = new FullScreenQuad(this.material);
    this.clearColor = new THREE.Color();
    this.hidden = [];
    this.focusPoint = new THREE.Vector3();
  }
  update(settings, radius, target, pixelRatio) {
    this.enabled = settings.dofEnabled && settings.dofStrength > 0 && settings.dofMaxBlur > 0;
    this.camera.updateMatrixWorld();
    const distance = settings.dofAutoFocus
      ? -this.focusPoint.copy(target).applyMatrix4(this.camera.matrixWorldInverse).z
      : settings.dofFocusDistance * radius;
    this.uniforms.focusDistance.value = Math.max(this.camera.near, distance);
    this.uniforms.focusRange.value = settings.dofFocusRange * radius;
    this.uniforms.strength.value = settings.dofStrength;
    this.uniforms.maxBlur.value = settings.dofMaxBlur * pixelRatio;
    this.uniforms.cameraNear.value = this.camera.near;
    this.uniforms.cameraFar.value = this.camera.far;
    this.uniforms.orthographicCamera.value = this.camera.isOrthographicCamera === true;
  }
  setSize(width, height) {
    this.depthTarget.setSize(width, height);
    this.uniforms.resolution.value.set(width, height);
  }
  render(renderer, writeBuffer, readBuffer) {
    const override = this.scene.overrideMaterial, background = this.scene.background;
    const autoClear = renderer.autoClear, shadowUpdate = renderer.shadowMap.needsUpdate;
    const clearAlpha = renderer.getClearAlpha(), renderTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.clearColor);
    try {
      this.scene.traverse((object) => {
        if (!object.visible) return;
        if (object.isLine || object.isPoints || object.isMesh && (Array.isArray(object.material) ? object.material : [object.material])
          .some((material) => !material.depthWrite || material.transparent || material.transmission > 0)) {
          this.hidden.push(object);
          object.visible = false;
        }
      });
      this.scene.overrideMaterial = this.depthMaterial;
      this.scene.background = null;
      renderer.autoClear = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(this.depthTarget);
      renderer.setClearColor(0xffffff, 1);
      renderer.clear();
      renderer.render(this.scene, this.camera);
    } finally {
      for (const object of this.hidden) object.visible = true;
      this.hidden.length = 0;
      this.scene.overrideMaterial = override;
      this.scene.background = background;
      renderer.autoClear = autoClear;
      renderer.shadowMap.needsUpdate = shadowUpdate;
      renderer.setClearColor(this.clearColor, clearAlpha);
      renderer.setRenderTarget(renderTarget);
    }
    this.uniforms.tColor.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  dispose() {
    this.depthTarget.dispose();
    this.depthMaterial.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
