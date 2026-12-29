// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// Per-conversation role storage and prompt regression tests. Aladdin Free Public License v9.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { collectPresets, readPresets, transferMedia } from "../character-transfer.js";
import { createChatCharacters, createCharacterStore, globalSettingsOnly, renameOrRemove } from "../chat-characters.js";

const templates = { "视频注入": { characterListTemplate: "{nameCN}" } };
const fresh = () => createChatCharacters(templates);

function host() {
  const messages = [];
  const writes = [];
  const ctx = {
    chatId: "first", chatMetadata: { other: 1, "st-chatu8": { data: { images: true } } },
    saveMetadata: async () => writes.push(structuredClone(ctx.chatMetadata))
  };
  const store = createCharacterStore(() => ctx, fresh, state => messages.push(state));
  return { ctx, store, messages, writes };
}

function addRole(data, traits, negative = "") {
  data.characterPresetId = "River";
  data.characterPresets.River = { nameCN: "溪", nameEN: "River", characterTraits: traits, negative, outfits: ["coat"] };
  data.characterEnablePresets[data.characterEnablePresetId].characters = [{ characterPresetName: "River", imageFileId: "photo" }];
}

test("chat headers persist independent libraries, even with identical role and file names", async () => {
  const { ctx, store, writes } = host();
  const a = store.current();
  assert.equal(ctx.chatMetadata["st-chatu8"].characters, undefined);
  addRole(a, "blue");
  a.outfitPresets.coat = { nameEN: "Coat" };
  a.characterCommonPresets[a.characterCommonPresetId].characters.push("River");
  a.outfitEnablePresets[a.outfitEnablePresetId].outfits.push("coat");
  a.bananaCharacterPresets["默认"].conversation.user.text = "first";
  a.injectionTemplates.presets["视频注入"].characterListTemplate = "A";
  a.presetGroups.characterPresets = [{ members: ["River"] }];
  store.save(a);
  await store.flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0]["st-chatu8"].data, { images: true });
  assert.equal(writes[0].other, 1);
  ctx.chatMetadata = {};
  ctx.groupId = 1;
  const b = store.current();
  assert.deepEqual(b, fresh());
  assert.equal(b.injectionTemplates.presets["视频注入"].characterListTemplate, "{nameCN}");
  addRole(b, "gold");
  store.save(b);
  await store.flush();
  assert.equal(writes.length, 2);
  ctx.groupId = null;
  ctx.chatMetadata = JSON.parse(JSON.stringify(writes[0]));
  assert.deepEqual(store.current(), a);
  assert.notEqual(store.current(), a);
  assert.equal(writes[1]["st-chatu8"].characters.characterPresets.River.characterTraits, "gold");
});

test("a pending save or stale dialog cannot attach data to a different chat or the start page", async () => {
  const { ctx, store, writes } = host();
  const a = store.current();
  addRole(a, "blue");
  store.save(a, true);
  const original = ctx.chatMetadata;
  ctx.chatId = "second";
  ctx.chatMetadata = {};
  await store.flush();
  store.save(a);
  await store.flush();
  assert.equal(store.isCurrent(a), false);
  assert.deepEqual(ctx.chatMetadata, {});
  assert.equal(original["st-chatu8"].characters, a);
  ctx.chatId = null;
  const empty = store.current();
  assert.equal(store.isCurrent(empty), false);
  store.save(empty);
  await store.flush();
  assert.equal(writes.length, 0);
  assert.deepEqual(ctx.chatMetadata, {});
});

test("unrelated host metadata updates preserve pending character edits", async () => {
  const { ctx, store, writes } = host();
  const data = store.current();
  addRole(data, "blue");
  store.save(data, true);
  ctx.chatMetadata = { ...ctx.chatMetadata, scenario: "river" };
  assert.equal(store.current(), data);
  await store.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].scenario, "river");
  assert.equal(writes[0]["st-chatu8"].characters.characterPresets.River.characterTraits, "blue");
});

test("failed saves can be retried, and an older completion cannot mark a newer edit saved", async () => {
  const { ctx, store, messages } = host();
  const data = store.current();
  let finish;
  ctx.saveMetadata = () => new Promise(resolve => { finish = resolve; });
  store.save(data, true);
  const pending = store.flush();
  addRole(data, "silver");
  store.save(data, true);
  finish();
  await pending;
  assert.equal(messages.at(-1), "saving");
  ctx.saveMetadata = async () => { throw Error("offline"); };
  await store.flush();
  assert.equal(messages.at(-1), "error");
  ctx.saveMetadata = async () => {};
  await store.flush();
  assert.equal(messages.at(-1), "saved");
});

test("global backup and import keep backend and non-role groups separate from chat data", () => {
  const data = fresh();
  addRole(data, "silver");
  data.presetGroups = { characterPresets: ["River"], outfitPresets: ["coat"], styles: ["ink"] };
  const global = globalSettingsOnly({ ...data, mode: "runninghub", runninghub_seed: -1 });
  assert.deepEqual(global, { mode: "runninghub", runninghub_seed: -1, presetGroups: { styles: ["ink"] } });
  assert.equal(data.presetGroups.characterPresets[0], "River");
});

test("gallery and dropdown renames keep media, list membership and outfit links intact", () => {
  const data = fresh();
  addRole(data, "silver");
  data.presetGroups.characterPresets = [{ members: ["River"] }];
  data.characterCommonPresets[data.characterCommonPresetId].characters = ["River"];
  data.outfitPresets.coat = { nameEN: "coat" };
  data.outfitEnablePresets[data.outfitEnablePresetId].outfits = ["coat"];
  assert.equal(renameOrRemove(data, "character", "River", "默认角色"), false);
  assert.equal(renameOrRemove(data, "character", "River", "Sky"), true);
  assert.equal(data.characterPresetId, "Sky");
  assert.deepEqual(data.characterEnablePresets[data.characterEnablePresetId].characters,
    [{ characterPresetName: "Sky", imageFileId: "photo" }]);
  assert.deepEqual(data.characterCommonPresets[data.characterCommonPresetId].characters, ["Sky"]);
  assert.deepEqual(data.presetGroups.characterPresets[0].members, ["Sky"]);
  renameOrRemove(data, "outfit", "coat", "jacket");
  assert.deepEqual(data.characterPresets.Sky.outfits, ["jacket"]);
  renameOrRemove(data, "outfit", "jacket");
  assert.deepEqual(data.characterPresets.Sky.outfits, []);
  assert.deepEqual(data.outfitEnablePresets[data.outfitEnablePresetId].outfits, []);
  renameOrRemove(data, "character", "Sky");
  assert.deepEqual(data.characterEnablePresets[data.characterEnablePresetId].characters, []);
  assert.equal(data.characterPresetId, "默认角色");
});

// Run the production tag parser without importing a Tavern installation or calling a backend.
const bundle = await readFile(new URL("../index.js", import.meta.url), "utf8");
function section(start, end) {
  const offset = bundle.indexOf(start);
  const until = bundle.indexOf(end, offset + start.length);
  assert.ok(offset >= 0 && until > offset, start);
  return bundle.slice(offset, until);
}
const parser = runInNewContext([
  section("function getSortedCharacterIds(", "function removeTrailingSlash("),
  section("function stripChineseAnnotations(", "function extractAndStripPromptSize("),
  section("function normalizeCharacterEnableEntry(", "const characterStore ="),
  section("function normalizeName(", "var init_characterprompt ="),
  "({expandGenerationPrompts, processCharacterPrompt})"
].join("\n"), { addLog() {} });

test("overlapping requests retain the input chat's positive and negative prompts", async () => {
  const a = fresh(), b = fresh();
  addRole(a, "blue hair", "no-rain");
  addRole(b, "gold hair", "no-fog");
  const tag = '$' + JSON.stringify({ name: "River", angle: "front" }) + '$';
  const [first, second, edited, blank] = await Promise.all([
    parser.expandGenerationPrompts(tag, "", a),
    parser.expandGenerationPrompts("", tag, b),
    parser.expandGenerationPrompts(tag, "another scene", a),
    parser.expandGenerationPrompts(tag, "", fresh())
  ]);
  assert.match(first.link, /blue hair/);
  assert.equal(first.negatives, "no-rain");
  assert.match(second.change, /gold hair/);
  assert.equal(second.negatives, "no-fog");
  assert.equal(edited.negatives, "");
  assert.doesNotMatch(blank.link, /blue hair|gold hair/);
  assert.equal(blank.negatives, "");
  const multi = parser.processCharacterPrompt(`Scene Composition: lake; Character 1 Prompt: ${tag};`, a);
  assert.match(multi, /blue hair/);
  assert.match(multi, /Character 1 UC:.*no-rain/);
});

test("worldbook expansion uses current chat values without changing cached source entries", () => {
  let expand, name = "A";
  runInNewContext(section("function setupWorldBookEventListener()", "var init_worldbook =") + "\nsetupWorldBookEventListener();", {
    eventSource13: { on(_event, handler) { expand = handler; } }, event_types2: {},
    generateCharacterListText: () => name, generateCommonCharacterListText: () => name + "-common",
    generateOutfitEnableListText: () => name + "-outfits"
  });
  const template = Object.freeze({ content: "{{角色启用列表}} / {{通用角色启用列表}} / {{通用服装启用列表}}" });
  for (const source of ["globalLore", "characterLore", "chatLore", "personaLore"]) {
    for (name of ["A", "B"]) {
      const entries = [template];
      expand({ [source]: entries });
      assert.equal(entries[0].content, name + " / " + name + "-common / " + name + "-outfits");
    }
  }
});

test("preset files include only linked records and reassign each shared attachment once", async () => {
  const data = fresh();
  addRole(data, "silver");
  const role = data.characterPresets.River;
  role.photoMedia = [{ id: "photo", description: "original" }];
  role.selectedPhotoId = "photo";
  role.audioMedia = [{ id: "audio" }];
  role.selectedAudioId = "audio";
  data.outfitPresets.coat = { photoImageIds: ["jacket"], previewImageId: "cover" };
  data.characterPresets.Unused = { nameEN: "other" };
  const { primary, related } = collectPresets(data, "character_enable", false);
  assert.deepEqual(Object.keys(related.characters), ["River"]);
  assert.deepEqual(Object.keys(related.outfits), ["coat"]);
  const packet = { format: "st-chatu8-presets", type: "character_enable", ...primary, ...related };
  const imported = readPresets(packet, "character_enable");
  let copies = 0;
  await transferMedia(packet, async (kind, id) => {
    copies++;
    return kind + "-new-" + id;
  });
  assert.equal(copies, 4);
  assert.equal(imported.characterPresets.River.selectedPhotoId, "image-new-photo");
  assert.equal(imported.characterPresets.River.photoMedia[0].id, "image-new-photo");
  assert.equal(imported.characterEnablePresets[data.characterEnablePresetId].characters[0].imageFileId, "image-new-photo");
  assert.equal(imported.characterPresets.River.selectedAudioId, "audio-new-audio");
  assert.equal(imported.outfitPresets.coat.previewImageId, "image-new-cover");
  assert.equal(role.photoMedia[0].id, "photo");
});

test("preset import rejects settings, unrelated file types and incomplete records", () => {
  const format = "st-chatu8-presets";
  assert.throws(() => readPresets({ mode: "runninghub" }, "character"));
  assert.throws(() => readPresets({ format, type: "outfit", outfits: {} }, "character"));
  assert.throws(() => readPresets({ format, type: "character", characters: { X: { photoMedia: 1 } } }, "character"));
  assert.throws(() => readPresets({ format, type: "character_enable", characterEnablePresets: { X: {} } }, "character_enable"));
  assert.throws(() => readPresets({ format, type: "banana_char", bananaCharacterPresets: { X: {} } }, "banana_char"));
});
