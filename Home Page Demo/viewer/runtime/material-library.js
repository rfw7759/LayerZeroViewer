export const MATERIAL_FIELDS = ['roughness', 'metalness', 'opacity', 'transmission', 'clearcoat'];
export const roughnessBreakupDefaults = { enabled: false, blend: 0.25, scale: 1 };

export function materialGroupName(name) {
  return (name || 'Ungrouped').trim().replace(/(?:_\d+)+$/, '') || 'Ungrouped';
}

export function newLibraryMaterial(name) {
  return { name, groupName: '', color: '#aaaaaa', roughness: 0.5, metalness: 0,
    opacity: 1, transmission: 0, clearcoat: 0, useGlobalRoughness: true };
}

export function createDefaultLibrary(finishFor) {
  const colors = { Black: '#242424', White: '#eeeeee', Blue: '#2463cc',
    Yellow: '#e0b629', Red: '#cc3333', Glass: '#ffffff' };
  return ['PowerCoat', 'Steel', 'Default', 'Black', 'White', 'Blue', 'Yellow', 'Red', 'Copper', 'Glass']
    .map((name) => ({
      ...newLibraryMaterial(name), groupName: name === 'PowerCoat' ? 'PowderCoated' : name,
      color: colors[name] || '#aaaaaa', ...finishFor(name),
      ...(name === 'Glass' ? { roughness: 0.08, transmission: 1 } : {}),
    }));
}

export function validateMaterialLibrary(document) {
  if (!document || document.version !== 1 || !Array.isArray(document.materials)
    || document.materials.length < 1 || document.materials.length > 128) {
    throw new Error('Expected a version 1 material library containing 1 to 128 materials.');
  }
  const names = new Set(), groups = new Set();
  const materials = document.materials.map((entry) => {
    if (!entry || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 80
      || typeof entry.groupName !== 'string' || entry.groupName.length > 80
      || typeof entry.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(entry.color)) throw new Error('Each material needs a name, group name and six-digit hex color.');
    const name = entry.name.trim(), groupName = entry.groupName.trim();
    if (names.has(name.toLowerCase())) throw new Error(`Duplicate material name: ${name}`);
    names.add(name.toLowerCase());
    if (groupName) {
      const group = materialGroupName(groupName);
      if (groups.has(group)) throw new Error(`Group "${group}" is assigned more than once. Use Apply to transfer its assignment.`);
      groups.add(group);
    }
    if (entry.useGlobalRoughness !== undefined && typeof entry.useGlobalRoughness !== 'boolean') {
      throw new Error(`${name}: useGlobalRoughness must be a boolean.`);
    }
    const material = { name, groupName, color: entry.color, useGlobalRoughness: entry.useGlobalRoughness ?? true };
    for (const field of MATERIAL_FIELDS) {
      if (!Number.isFinite(entry[field]) || entry[field] < 0 || entry[field] > 1) {
        throw new Error(`${name}: ${field} must be between 0 and 1.`);
      }
      material[field] = entry[field];
    }
    return material;
  });
  if (!materials.some((entry) => entry.name === 'Default')) throw new Error('The Default fallback material must be retained.');
  if (document.roughnessBreakup !== undefined && (!document.roughnessBreakup
    || typeof document.roughnessBreakup !== 'object' || Array.isArray(document.roughnessBreakup))) {
    throw new Error('Roughness breakup settings must be an object.');
  }
  const roughnessBreakup = { ...roughnessBreakupDefaults, ...document.roughnessBreakup };
  if (typeof roughnessBreakup.enabled !== 'boolean'
    || !Number.isFinite(roughnessBreakup.blend) || roughnessBreakup.blend < 0 || roughnessBreakup.blend > 1
    || !Number.isFinite(roughnessBreakup.scale) || roughnessBreakup.scale < 0.05 || roughnessBreakup.scale > 50) {
    throw new Error('Roughness breakup needs an enabled flag, blend between 0 and 1, and scale between 0.05 and 50.');
  }
  return { version: 1, materials, roughnessBreakup: {
    enabled: roughnessBreakup.enabled, blend: roughnessBreakup.blend, scale: roughnessBreakup.scale,
  } };
}

export function libraryBindings(materials) {
  return Object.fromEntries(materials.filter((entry) => entry.groupName.trim())
    .map((entry) => [materialGroupName(entry.groupName), entry.name]));
}
