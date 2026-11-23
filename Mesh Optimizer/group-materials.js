import { getMaterialFinish, parseGlb } from './pipeline.js';
import { materialGroupName, libraryBindings } from './material-library.js';
export { materialGroupName } from './material-library.js';

export function createGroupPalette(json, library = null) {
  const palette = library ? structuredClone(library) : [];
  const byName = new Map(palette.map((entry, index) => [entry.name, index]));
  const bindings = library ? libraryBindings(library) : null;
  const nodes = json.nodes || [];
  const children = new Set(nodes.flatMap((node) => node.children || []));
  const originalMeshes = json.meshes || [];
  const meshes = [];
  const colors = { blue: '#2463cc', red: '#cc3333', green: '#338855', black: '#242424',
    white: '#eeeeee', grey: '#888888', gray: '#888888', yellow: '#e0b629' };
  const visit = (index, group) => {
    const node = nodes[index];
    if (node.mesh !== undefined) {
      const name = materialGroupName(group);
      const materialName = library ? (Object.hasOwn(bindings, name) ? bindings[name] : 'Default') : name;
      if (library) node.extras = { ...node.extras, materialGroup: name };
      if (!byName.has(materialName)) {
        byName.set(materialName, palette.length);
        palette.push({ name: materialName, color: colors[name.toLowerCase()] || '#aaaaaa',
          roughness: 0.5, metalness: 0, opacity: 1, transmission: 0, clearcoat: 0,
          ...getMaterialFinish(name) });
      }
      const mesh = structuredClone(originalMeshes[node.mesh]);
      for (const primitive of mesh.primitives) {
        primitive.material = byName.get(materialName);
        delete primitive.attributes.COLOR_0;
        if (primitive.extensions) delete primitive.extensions.KHR_materials_variants;
      }
      node.mesh = meshes.length;
      meshes.push(mesh);
    }
    const nextGroup = node.mesh === undefined ? (node.name || group) : group;
    for (const child of node.children || []) visit(child, nextGroup);
  };
  nodes.forEach((node, index) => { if (!children.has(index)) visit(index, 'Ungrouped'); });
  json.meshes = meshes;
  json.materials = palette.map(paletteMaterial);
  return palette;
}

function linear(value) {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function paletteMaterial(entry) {
  const rgb = [1, 3, 5].map((start) => linear(parseInt(entry.color.slice(start, start + 2), 16) / 255));
  return {
    name: entry.name,
    extras: { paletteGroup: entry.name },
    pbrMetallicRoughness: { baseColorFactor: [...rgb, entry.opacity],
      metallicFactor: entry.metalness, roughnessFactor: entry.roughness },
    alphaMode: entry.opacity < 1 ? 'BLEND' : 'OPAQUE',
    extensions: {
      KHR_materials_transmission: { transmissionFactor: entry.transmission },
      KHR_materials_clearcoat: { clearcoatFactor: entry.clearcoat },
    },
  };
}

export function applyPalette(json, palette) {
  const entries = new Map(palette.map((entry) => [entry.name, entry]));
  json.materials = (json.materials || []).map((material) => {
    const entry = entries.get(material.extras?.paletteGroup);
    return entry ? paletteMaterial(entry) : material;
  });
  json.extensionsUsed = [...new Set([...(json.extensionsUsed || []),
    'KHR_materials_transmission', 'KHR_materials_clearcoat'])];
}

export function applyMaterialLibrary(json, palette, bindings, defaultUnmatched = false) {
  const entries = new Map(palette.map((entry) => [entry.name, entry]));
  if (!entries.has('Default')) throw new Error('The Default fallback material is missing.');
  json.materials = (json.materials || []).map((material) => {
    const name = material.extras?.paletteGroup;
    return name ? paletteMaterial(entries.get(name) || entries.get('Default')) : material;
  });
  const indices = new Map();
  json.materials.forEach((material, index) => {
    if (material.extras?.paletteGroup) indices.set(material.extras.paletteGroup, index);
  });
  for (const entry of palette) if (!indices.has(entry.name)) {
    indices.set(entry.name, json.materials.length);
    json.materials.push(paletteMaterial(entry));
  }
  const nodes = json.nodes || [];
  const references = new Map();
  for (const node of nodes) if (node.mesh !== undefined) references.set(node.mesh, (references.get(node.mesh) || 0) + 1);
  const children = new Set(nodes.flatMap((node) => node.children || []));
  const visit = (index, group) => {
    const node = nodes[index];
    const explicit = node.extras?.materialGroup;
    const meshGroup = materialGroupName(explicit || group);
    if (node.mesh !== undefined) {
      node.extras = { ...node.extras, materialGroup: meshGroup };
      const name = Object.hasOwn(bindings, meshGroup) ? bindings[meshGroup] : defaultUnmatched ? 'Default' : null;
      if (name !== null) {
        if (!indices.has(name)) throw new Error(`Unknown assigned material: ${name}`);
        if (references.get(node.mesh) > 1) {
          const original = node.mesh;
          node.mesh = json.meshes.length;
          json.meshes.push(structuredClone(json.meshes[original]));
          references.set(original, references.get(original) - 1);
          references.set(node.mesh, 1);
        }
        for (const primitive of json.meshes[node.mesh].primitives) {
          primitive.material = indices.get(name);
          delete primitive.attributes.COLOR_0;
          if (primitive.extensions) delete primitive.extensions.KHR_materials_variants;
        }
      }
    }
    const nextGroup = explicit || (node.mesh === undefined ? node.name || group : group);
    for (const child of node.children || []) visit(child, nextGroup);
  };
  nodes.forEach((node, index) => { if (!children.has(index)) visit(index, 'Ungrouped'); });
  json.extensionsUsed = [...new Set([...(json.extensionsUsed || []),
    'KHR_materials_transmission', 'KHR_materials_clearcoat'])];
}

export function paletteGlb(buffer, palette, bindings = null, defaultUnmatched = false) {
  const { json, bin } = parseGlb(buffer);
  if (bindings === null) applyPalette(json, palette);
  else applyMaterialLibrary(json, palette, bindings, defaultUnmatched);
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4;
  const binLength = Math.ceil(bin.length / 4) * 4;
  const output = new Uint8Array(28 + jsonLength + binLength);
  const view = new DataView(output.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, output.length, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + jsonLength);
  output.set(text, 20);
  view.setUint32(20 + jsonLength, binLength, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true);
  output.set(bin, 28 + jsonLength);
  return output.buffer;
}
