// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// Shared preset controls and list editing for the current chat. Aladdin Free Public License v9.
import { presetTypes, renameOrRemove } from "./chat-characters.js";

const listTypes = {
  char_outfit: ["character", "outfit", "outfits"],
  character_enable: ["characterEnable", "character", "characters"],
  character_common: ["characterCommon", "character", "characters"],
  outfit_enable: ["outfitEnable", "outfit", "outfits"]
};

const selected = (data, key) => data[key + "Presets"][data[key + "PresetId"]];
const entryName = entry => typeof entry === "string" ? entry : entry.characterPresetName;
const names = entries => (entries || []).map(entryName);
const byId = id => document.getElementById(id);

function renderOptions(select, collection, current, query, placeholder) {
  const options = placeholder ? [new Option(placeholder, "")] : [];
  for (const name of Object.keys(collection).sort((a, b) => a.localeCompare(b, "zh-CN"))) {
    const { nameCN, nameEN } = collection[name];
    const label = [...new Set([name, nameCN, nameEN].filter(Boolean))].join(" · ");
    if (!query || name === current || label.toLowerCase().includes(query)) {
      options.push(new Option(label, name));
    }
  }
  select.replaceChildren(...options);
  select.value = current;
}

function createToolbar(container, type, label) {
  const button = (action, icon, text, more = "") =>
    `<button type="button" id="${type}_${action}" class="ch-tool ${more}" title="${text}" aria-label="${text}"><i class="fa-solid fa-${icon}" aria-hidden="true"></i><span>${text}</span></button>`;
  const hasGallery = type === "character" || type === "outfit";
  container.innerHTML = `
    <div class="ch-tools">
      <select id="${type}_preset_id" class="st-chatu8-select" aria-label="当前${label}预设"></select>
      ${button("new", "plus", "新建", "ch-primary")}
      ${button("more", "ellipsis", "更多操作", "ch-icon-only")}
    </div>
    <div class="ch-tool-menu" id="${type}_actions" hidden>
      <input type="search" id="${type}_preset_search" class="st-chatu8-text-input" placeholder="筛选${label}预设" aria-label="筛选${label}预设">
      ${hasGallery ? button("visual_select", "images", "图册") : ""}
      ${button("rename", "pen", "重命名")}
      ${button("save_as", "clone", "复制")}
      ${button("import", "file-import", "导入") + button("export", "file-export", "导出当前") + button("export_all", "download", "导出全部")}
      ${button("delete", "trash-can", "删除", "ch-danger")}
    </div>`;
  const menu = byId(type + "_actions");
  const more = byId(type + "_more");
  more.setAttribute("aria-controls", menu.id);
  more.setAttribute("aria-expanded", "false");
  more.onclick = () => {
    menu.hidden = !menu.hidden;
    more.setAttribute("aria-expanded", String(!menu.hidden));
    if (menu.hidden) {
      const search = byId(type + "_preset_search");
      search.value = "";
      search.oninput();
    }
  };
}

export function bindCharacterEditor(root, { store, ask, confirm, warn, load, updateEnabled, importPresets, exportPresets }) {
  const { current, save, isCurrent } = store;
  let bound;
  function refreshOptions(type) {
    const { key, initial } = presetTypes[type];
    const id = bound[key + "PresetId"];
    renderOptions(byId(type + "_preset_id"), bound[key + "Presets"], id, byId(type + "_preset_search").value.trim().toLowerCase());
    byId(type + "_rename").disabled = byId(type + "_delete").disabled = id === initial;
  }

  function refreshLists() {
    for (const [id, [owner, , field]] of Object.entries(listTypes)) {
      const items = names(selected(bound, owner)[field]);
      byId(id + "_list").value = items.join("\n");
      renderList(id, items);
    }
    const on = names(selected(bound, "characterEnable").characters).includes(bound.characterPresetId);
    byId("ch-enable-current").checked = on;
    byId("ch-enabled-name").textContent = bound.characterEnablePresetId;
  }

  function renderList(id, items) {
    const [, source] = listTypes[id];
    const options = bound[source + "Presets"];
    const query = byId(id + "_search").value.trim().toLowerCase();
    const included = new Set(items);
    const available = Object.fromEntries(Object.entries(options).filter(([name]) => !included.has(name)));
    const select = byId(id + "_selector");
    renderOptions(select, available, "", query, source === "character" ? "选择角色" : "选择服装");
    byId(id + "_search").hidden = Object.keys(options).length < 7 && !query;
    byId(id + "_add").disabled = select.options.length < 2;
    if (select.options.length === 2) select.selectedIndex = 1;
    const chips = byId(id + "_items");
    chips.replaceChildren();
    if (!items.length) chips.textContent = source === "character" ? "尚未添加角色" : "尚未添加服装";
    for (const name of items) {
      const chip = document.createElement("button");
      chip.type = "button";
      const missing = !Object.hasOwn(options, name);
      chip.textContent = name + (missing ? "（未找到）" : "") + "  ×";
      chip.classList.toggle("ch-missing", missing);
      chip.setAttribute("aria-label", "移除 " + name);
      chip.onclick = () => setList(id, items.filter(item => item !== name));
      chips.append(chip);
    }
  }

  function setList(id, items, typing = false) {
    if (!isCurrent(bound)) return;
    const [owner, , field] = listTypes[id];
    if (id === "character_enable") updateEnabled(bound, items);
    else selected(bound, owner)[field] = items;
    if (typing) {
      renderList(id, items);
      if (id === "character_enable") byId("ch-enable-current").checked = items.includes(bound.characterPresetId);
    } else {
      byId(id + "_search").value = "";
      refreshLists();
    }
    save(bound, typing);
  }

  function refresh() {
    const data = current();
    if (bound !== data) {
      bound = data;
      root.querySelectorAll('input[type=search], input[type=file], [id$="_test_input"]').forEach(el => el.value = "");
      root.querySelectorAll('[id$="_result"]').forEach(el => el.style.display = "none");
      root.querySelectorAll('[id$="_test_content"]').forEach(el => el.replaceChildren());
      root.querySelectorAll("details[open]").forEach(el => el.open = false);
    }
    for (const type of Object.keys(presetTypes)) {
      byId(type + "_preset_search").value = "";
      refreshOptions(type);
      byId(type + "_actions").hidden = true;
      byId(type + "_more").setAttribute("aria-expanded", "false");
    }
    refreshLists();
    load(data);
  }

  for (const [type, { key, label, empty }] of Object.entries(presetTypes)) {
    createToolbar(root.querySelector(`[data-preset="${type}"]`), type, label);
    const keyId = key + "PresetId";
    byId(type + "_import").onclick = () => importPresets(type);
    byId(type + "_export").onclick = () => exportPresets(type, false);
    byId(type + "_export_all").onclick = () => exportPresets(type, true);
    byId(type + "_preset_search").oninput = () => refreshOptions(type);
    byId(type + "_preset_id").onchange = event => {
      if (!isCurrent(bound)) return;
      bound[keyId] = event.target.value;
      save(bound);
      refresh();
    };
    for (const action of ["new", "rename", "save_as", "delete"]) {
      byId(type + "_" + action).onclick = async () => {
        const data = bound;
        const from = data[keyId];
        const presets = data[key + "Presets"];
        if (action === "delete") {
          if (!await confirm(`从此会话删除「${from}」及其列表引用？`)) return;
          if (!isCurrent(data) || !renameOrRemove(data, type, from)) return;
        } else {
          const verb = { new: "新建", rename: "重命名", save_as: "复制" }[action];
          const name = (await ask(verb + label + "预设", action === "rename" ? from : "") || "").trim();
          if (!name || !isCurrent(data) || (name === from && action === "rename")) return;
          if (name in presets) return warn("预设名已存在，请换一个名称");
          if (action === "rename") {
            if (!renameOrRemove(data, type, from, name)) return;
          } else {
            presets[name] = action === "new" ? empty() : structuredClone(presets[from]);
          }
          data[keyId] = name;
        }
        save(data);
        refresh();
      };
    }
  }

  for (const [id, [owner, , field]] of Object.entries(listTypes)) {
    const list = () => names(selected(bound, owner)[field]);
    byId(id + "_search").oninput = () => renderList(id, list());
    byId(id + "_add").onclick = () => {
      const name = byId(id + "_selector").value;
      if (!name) return warn("请先选择要添加的预设");
      setList(id, [...list(), name]);
    };
    byId(id + "_list").oninput = event => {
      const items = event.target.value.split("\n").map(s => s.trim()).filter(Boolean);
      setList(id, [...new Set(items)], true);
    };
  }
  byId("ch-enable-current").onchange = event => {
    const items = names(selected(bound, "characterEnable").characters).filter(name => name !== bound.characterPresetId);
    if (event.target.checked) items.push(bound.characterPresetId);
    setList("character_enable", items);
  };
  root.addEventListener("focusout", store.flush);
  return { refresh, isBound: () => bound === current() };
}

// Both photo editors support the same controls. Edits unlink a reference only:
// another preset, or a branch of this chat, may still point to the same file.
export function showPresetPhotos(key, ids, index, { store, read, confirm, reload }) {
  const data = store.current();
  const preset = selected(data, key);
  if (!ids.length || !store.isCurrent(data)) return;
  const dialog = document.createElement("div");
  dialog.className = "st-chatu8-confirm-backdrop ch-role-photos";
  dialog.dataset.chRoleDialog = "";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", "选择预设照片");
  dialog.tabIndex = -1;
  dialog.innerHTML = `
    <div class="ch-photo-bar">
      <button type="button" data-step="-1" aria-label="上一张"><i class="fa-solid fa-chevron-left"></i></button>
      <span aria-live="polite"></span>
      <button type="button" data-step="1" aria-label="下一张"><i class="fa-solid fa-chevron-right"></i></button>
      <button type="button" data-done>完成</button>
    </div>
    <img alt="预设照片">
    <div class="ch-photo-bar">
      <a download>下载</a>
      <button type="button" data-remove>移除照片</button>
      <button type="button" data-keep>仅保留此张</button>
    </div>`;
  document.getElementById("st-chatu8-settings").append(dialog);
  const image = dialog.querySelector("img");
  const download = dialog.querySelector("a");
  const remaining = [...ids];
  const current = () => dialog.isConnected && store.isCurrent(data) && selected(data, key) === preset;
  const close = () => dialog.remove();
  function commit() {
    if (!current()) return;
    if (key === "character") {
      preset.photoMedia = preset.photoMedia.filter(item => remaining.includes(item.id));
      preset.selectedPhotoId = remaining[index] || null;
      for (const list of Object.values(data.characterEnablePresets)) {
        for (const entry of list.characters) {
          if (entry.imageFileId && entry.characterPresetName === data.characterPresetId && !remaining.includes(entry.imageFileId)) {
            entry.imageFileId = null;
            entry.imageDescription = "";
          }
        }
      }
    } else {
      preset.photoImageIds = remaining;
      preset.selectedPhotoIndex = index;
    }
    store.save(data);
    reload(preset);
  }
  async function show(next) {
    if (next < 0 || next >= remaining.length || !current()) return;
    index = next;
    const id = remaining[index];
    dialog.querySelector("span").textContent = `${index + 1} / ${remaining.length}`;
    dialog.querySelector('[data-step="-1"]').disabled = index === 0;
    dialog.querySelector('[data-step="1"]').disabled = index === remaining.length - 1;
    dialog.querySelector("[data-keep]").disabled = remaining.length === 1;
    download.removeAttribute("href");
    image.removeAttribute("src");
    const url = await read(id);
    if (!current() || remaining[index] !== id) return;
    if (!url) {
      image.alt = "无法加载这张照片";
      return;
    }
    image.src = download.href = url;
    const format = /^data:image\/(\w+)/.exec(url)?.[1] || "png";
    download.download = `${preset.nameCN || preset.nameEN || data[key + "PresetId"]}_${index + 1}.${format}`;
  }
  async function remove(others) {
    if (!await confirm(others ? "仅保留这张照片？" : "从当前预设移除这张照片？") || !current()) return;
    if (others) remaining.splice(0, remaining.length, remaining[index]);
    else remaining.splice(index, 1);
    index = Math.max(0, Math.min(index, remaining.length - 1));
    commit();
    if (remaining.length) show(index);
    else close();
  }
  const done = () => { commit(); close(); };
  dialog.querySelector("[data-done]").onclick = done;
  dialog.querySelector("[data-remove]").onclick = () => remove(false);
  dialog.querySelector("[data-keep]").onclick = () => remove(true);
  dialog.querySelectorAll("[data-step]").forEach(btn => btn.onclick = () => show(index + Number(btn.dataset.step)));
  dialog.onkeydown = event => {
    if (event.key === "ArrowLeft") show(index - 1);
    if (event.key === "ArrowRight") show(index + 1);
    if (event.key === "Escape") done();
  };
  let start;
  image.onpointerdown = event => { start = event.clientX; };
  image.onpointerup = event => {
    if (Math.abs(event.clientX - start) > 45) show(index + Math.sign(start - event.clientX));
  };
  dialog.focus();
  show(index);
}

export function chooseCharacterExport(title, relatedNames) {
  const dialog = document.createElement("dialog");
  dialog.className = "ch-role-export";
  dialog.dataset.chRoleDialog = "";
  dialog.setAttribute("aria-labelledby", "ch-export-title");
  dialog.innerHTML = `
    <form method="dialog">
      <h3 id="ch-export-title"></h3>
      <label><input type="checkbox" name="linked">同时导出关联角色和服装</label>
      <p></p>
      <label><input type="checkbox" name="encoded">使用 Base64 编码文本</label>
      <p>导出文件含角色资料和附件，请妥善保管。</p>
      <div class="st-chatu8-confirm-buttons">
        <button class="st-chatu8-btn" value="cancel">取消</button>
        <button class="st-chatu8-btn" value="export">导出 JSON</button>
      </div>
    </form>`;
  const form = dialog.querySelector("form");
  dialog.querySelector("h3").textContent = title;
  const linked = form.elements.linked;
  const references = dialog.querySelector("p");
  if (relatedNames.length) {
    references.textContent = relatedNames.slice(0, 5).join("、") + (relatedNames.length > 5 ? `等 ${relatedNames.length} 项` : "");
  } else {
    linked.parentElement.hidden = references.hidden = true;
  }
  document.getElementById("st-chatu8-settings").append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "export" ? { linked: linked.checked, encoded: form.elements.encoded.checked } : null);
    };
    dialog.addEventListener("ch-dispose", () => dialog.close(), { once: true });
    dialog.showModal();
  });
}
