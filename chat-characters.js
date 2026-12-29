// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// Per-chat character presets, references and persistence. Aladdin Free Public License v9.

export const presetTypes = {
  character: { key: "character", label: "角色", initial: "默认角色", empty: () => ({
    nameCN: "", nameEN: "", outfits: [], photoMedia: [], audioMedia: []
  }) },
  outfit: { key: "outfit", label: "服装", initial: "默认服装", empty: () => ({
    nameCN: "", nameEN: "", photoImageIds: []
  }) },
  character_enable: { key: "characterEnable", label: "启用列表", initial: "默认启用列表", empty: () => ({ characters: [] }) },
  character_common: { key: "characterCommon", label: "通用角色列表", initial: "默认通用角色列表", empty: () => ({ characters: [] }) },
  outfit_enable: { key: "outfitEnable", label: "通用服装列表", initial: "默认服装列表", empty: () => ({ outfits: [] }) },
  banana_char: { key: "bananaCharacter", label: "Banana 角色", initial: "默认", empty: () => ({
    triggers: "", conversation: { user: { text: "" }, model: { text: "" } }
  }) }
};

export function createChatCharacters(templates) {
  const data = {
    presetGroups: {},
    injectionTemplates: { presets: structuredClone(templates), currentPresetId: "视频注入" }
  };
  for (const { key, initial, empty } of Object.values(presetTypes)) {
    data[key + "Presets"] = { [initial]: empty() };
    data[key + "PresetId"] = initial;
  }
  return data;
}

// The host also uses extension_settings for backups, AI settings queries and imports.
// None of those paths should carry a character library.
export function globalSettingsOnly(settings) {
  const result = { ...settings };
  for (const { key } of Object.values(presetTypes)) {
    delete result[key + "Presets"];
    delete result[key + "PresetId"];
  }
  delete result.injectionTemplates;
  delete result.characterConfigSchemaVersion;
  delete result.characterAI;
  delete result.outfitAI;
  if (result.presetGroups) {
    result.presetGroups = { ...result.presetGroups };
    delete result.presetGroups.characterPresets;
    delete result.presetGroups.outfitPresets;
  }
  return result;
}

// Resolve from the host every time. An avatar, character name or chat file name
// alone cannot identify a conversation, and the host can replace chatMetadata.
export function createCharacterStore(getContext, defaults, onStatus) {
  let active;
  let timer;
  let dirty = false;
  let revision = 0;

  function current() {
    const ctx = getContext();
    const metadata = ctx?.chatId ? ctx.chatMetadata : null;
    const saved = metadata?.["st-chatu8"]?.characters;
    // updateChatMetadata may shallow-copy a header while a text edit is pending.
    if (active && saved && saved === active.data) {
      active.metadata = metadata;
    } else if (!active || active.metadata !== metadata || active.saved !== saved) {
      clearTimeout(timer);
      dirty = false;
      revision++;
      active = { metadata, saved, data: saved || defaults() };
    }
    return active.data;
  }

  function isCurrent(data) {
    return current() === data && !!active.metadata;
  }

  async function flush() {
    clearTimeout(timer);
    if (!dirty) return;
    const data = active.data;
    if (!isCurrent(data)) return;
    dirty = false;
    const version = revision;
    try {
      await getContext().saveMetadata();
      if (version === revision && isCurrent(data)) onStatus?.("saved");
    } catch (error) {
      if (version === revision && isCurrent(data)) {
        dirty = true;
        onStatus?.("error", error);
      }
    }
  }

  function save(data, defer = false) {
    if (!isCurrent(data)) return;
    const bucket = active.metadata["st-chatu8"] ??= {};
    active.saved = bucket.characters = data;
    revision++;
    if (!dirty) onStatus?.("saving");
    dirty = true;
    clearTimeout(timer);
    if (defer) timer = setTimeout(flush, 400);
    else queueMicrotask(flush);
  }

  return { current, isCurrent, save, flush };
}

function replaceName(list, from, to) {
  return list.flatMap(entry => {
    const name = typeof entry === "string" ? entry : entry.characterPresetName;
    if (name !== from) return [entry];
    if (!to) return [];
    return [typeof entry === "string" ? to : { ...entry, characterPresetName: to }];
  });
}

// Keep references and the active selection consistent for both editors and the gallery.
export function renameOrRemove(data, type, from, to) {
  const { key, initial } = presetTypes[type];
  const collection = key + "Presets";
  const presets = data[collection];
  if (from === initial || !Object.hasOwn(presets, from) || (to && to in presets)) return false;
  if (to) presets[to] = presets[from];
  delete presets[from];
  if (data[key + "PresetId"] === from) data[key + "PresetId"] = to || initial;
  for (const group of data.presetGroups[collection] || []) {
    group.members = replaceName(group.members, from, to);
  }
  if (key === "character") {
    for (const preset of [...Object.values(data.characterEnablePresets), ...Object.values(data.characterCommonPresets)]) {
      preset.characters = replaceName(preset.characters, from, to);
    }
  } else if (key === "outfit") {
    for (const preset of [...Object.values(data.characterPresets), ...Object.values(data.outfitEnablePresets)]) {
      preset.outfits = replaceName(preset.outfits || [], from, to);
    }
  }
  return true;
}
