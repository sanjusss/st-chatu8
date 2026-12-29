// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// Typed per-chat preset transfers and attachment remapping. Aladdin Free Public License v9.
import { presetTypes } from "./chat-characters.js";

const fileKey = type => ({ character: "characters", outfit: "outfits" })[type] || presetTypes[type].key + "Presets";
const record = value => value && typeof value === "object" && !Array.isArray(value);
const include = (source, names) => Object.fromEntries([...new Set(names)]
  .filter(name => Object.hasOwn(source, name)).map(name => [name, source[name]]));

export function collectPresets(data, type, all) {
  const { key } = presetTypes[type];
  const presets = data[key + "Presets"];
  const id = data[key + "PresetId"];
  const primary = all ? presets : { [id]: presets[id] };
  const related = {};
  if (type === "character_enable" || type === "character_common") {
    const entries = Object.values(primary).flatMap(list => list.characters);
    related.characters = include(data.characterPresets, entries.map(entry => typeof entry === "string" ? entry : entry.characterPresetName));
  }
  if (type === "outfit" && all) {
    related.characters = Object.fromEntries(Object.entries(data.characterPresets)
      .filter(([, role]) => role.outfits?.some(name => Object.hasOwn(primary, name))));
  } else if (type !== "outfit") {
    const sources = type === "character" || type === "outfit_enable" ? primary : related.characters || {};
    related.outfits = include(data.outfitPresets, Object.values(sources).flatMap(item => item.outfits || []));
  }
  for (const field of Object.keys(related)) {
    if (!Object.keys(related[field]).length) delete related[field];
  }
  return structuredClone({ primary: { [fileKey(type)]: primary }, related });
}

function validateGroup(group, key) {
  if (!record(group) || !Object.keys(group).length) throw new Error("请选择匹配的预设文件");
  for (const [name, preset] of Object.entries(group)) {
    if (!name.trim() || name in Object.prototype || !record(preset)) throw new Error("预设名称或格式无效");
    for (const field of ["photoMedia", "audioMedia"]) {
      const media = preset[field];
      if (media !== undefined && (!Array.isArray(media) || !media.every(item => typeof item?.id === "string"))) {
        throw new Error("附件列表格式无效");
      }
    }
    if (preset.photoImageIds !== undefined && !Array.isArray(preset.photoImageIds)) throw new Error("服装照片格式无效");
    if (key === "characterEnable" || key === "characterCommon") {
      if (!Array.isArray(preset.characters) || !preset.characters.every(entry =>
        key === "characterCommon" ? typeof entry === "string" : typeof entry?.characterPresetName === "string"
      )) throw new Error("角色列表格式无效");
    }
    if (key === "outfitEnable" || preset.outfits !== undefined) {
      if (!Array.isArray(preset.outfits) || !preset.outfits.every(name => typeof name === "string")) throw new Error("服装列表格式无效");
    }
    if (key === "bananaCharacter" && (!record(preset.conversation?.user) || !record(preset.conversation?.model))) {
      throw new Error("参考对话格式无效");
    }
  }
}

export function readPresets(file, type) {
  if (!record(file) || file.type !== type || file.format !== "st-chatu8-presets") {
    throw new Error("请选择从「" + presetTypes[type].label + "」导出的预设文件");
  }
  const groups = {};
  for (const item of new Set([type, "character", "outfit"])) {
    const group = file[fileKey(item)];
    if (item !== type && !group) continue;
    const { key } = presetTypes[item];
    validateGroup(group, key);
    groups[key + "Presets"] = group;
  }
  return groups;
}

// Yield only file references. Never follow an arbitrary file id from an import.
function* mediaFields(presets) {
  for (const role of Object.values(presets.characters || {})) {
    for (const item of role.photoMedia || []) yield [item, "id", "image"];
    for (const item of role.audioMedia || []) yield [item, "id", "audio"];
    yield [role, "selectedPhotoId", "image"];
    yield [role, "selectedAudioId", "audio"];
    yield [role, "previewImageId", "image"];
  }
  for (const outfit of Object.values(presets.outfits || {})) {
    for (const index of (outfit.photoImageIds || []).keys()) yield [outfit.photoImageIds, index, "image"];
    yield [outfit, "previewImageId", "image"];
  }
  for (const list of Object.values(presets.characterEnablePresets || {})) {
    for (const entry of list.characters) {
      yield [entry, "imageFileId", "image"];
      yield [entry, "audioFileId", "audio"];
    }
  }
  for (const preset of Object.values(presets.bananaCharacterPresets || {})) {
    for (const role of ["user", "model"]) yield [preset.conversation[role], "imageId", "image"];
  }
}

export async function transferMedia(presets, copy) {
  const mapping = new Map();
  for (const [owner, key, kind] of mediaFields(presets)) {
    const id = owner[key];
    if (!id) continue;
    if (typeof id !== "string") throw new Error("附件标识无效");
    const ref = kind + ":" + id;
    if (!mapping.has(ref)) mapping.set(ref, await copy(kind, id, mapping.size));
    owner[key] = mapping.get(ref);
  }
}
