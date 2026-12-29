// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// Exercise the installable extension against an in-memory host. Aladdin Free Public License v9.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const { chromium } = createRequire(import.meta.url)("playwright");
const plugin = fileURLToPath(new URL("../", import.meta.url));
const host = resolve(process.argv[2] || "../TauriTavern/src");
const base = "/scripts/extensions/third-party/st-chatu8/";
const styles = (await readFile(join(host, "index.html"), "utf8")).split("\n")
  .filter(line => /<link .*stylesheet/.test(line) && !/custom|https?:/.test(line)).join("\n");
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
  ${styles}<link rel="stylesheet" href="${base}style.css"></head>
  <body><div id="top-bar"></div><div id="top-settings-holder"></div>
  <script src="/lib/jquery-3.5.1.min.js"></script>
  <script>window.toastr = new Proxy({ options: {} }, {get: (t,k) => t[k] || (()=>{})});</script>
  <script type="module" src="${base}index.js"></script></body></html>`;

// Each chat is restored from the last saved snapshot. The two direct chats use
// the same avatar, and the group uses the same metadata API as TauriTavern.
const hostModule = `
const listeners = new Map(), headers = new Map();
export const eventSource = {
  on(key, fn) { if (!listeners.has(key)) listeners.set(key, []); listeners.get(key).push(fn); },
  async emit(key, ...args) { for (const fn of listeners.get(key) || []) await fn(...args); },
  off() {}, removeListener() {}, once() {}, makeLast() {}, makeFirst() {}
};
export const event_types = new Proxy({}, {get: (_,key) => key});
export const world_names = [], world_info = {}, extensionTypes = {};
export const chat = [{ mes: "hello", name: "Guest" }];
export const extension_settings = { "st-chatu8": {
  mode: "runninghub", videoChannel: "none", cacheStorageMigrated: true, enable_chatu8_fab: false
} };
export const saveSettings = () => {}, saveSettingsDebounced = saveSettings, saveChat = saveSettings,
  saveChatDebounced = saveSettings, saveChatConditional = saveSettings, reloadCurrentChat = saveSettings;
export const substituteParams = text => text, messageFormatting = substituteParams;
export async function saveMetadata() {
  if (ctx.chatId) headers.set(ctx.chatId, structuredClone(ctx.chatMetadata));
}
const ctx = {
  chatId: "first", chatMetadata: {}, name1: "Player", name2: "Guest", characterId: 0,
  characters: [{name: "Guest", avatar: "guest.png", data: {}}], chat,
  saveMetadata, saveMetadataDebounced: saveSettings, getRequestHeaders: () => ({}),
  extensionSettings: extension_settings, eventSource, eventTypes: event_types
};
export const getContext = () => ({...ctx});
window.SillyTavern = { getContext };
window.openTestChat = async (id, groupId) => {
  ctx.chatId = id;
  ctx.groupId = groupId;
  ctx.chatMetadata = structuredClone(headers.get(id) || {});
  await eventSource.emit("CHAT_CHANGED", id);
};`;

async function intercept(route) {
  const { origin, pathname } = new URL(route.request().url());
  const path = decodeURIComponent(pathname);
  if (origin !== "http://localhost" || path.includes("..")) return route.fulfill({ status: 404 });
  if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
  if (path === "/csrf-token") return route.fulfill({ json: { token: "fixture" } });
  if (path.startsWith("/api/")) return route.fulfill({ json: [] });
  if (path === "/host.js" || /^\/(scripts\/)?(script|extensions|st-context|world-info)\.js$/.test(path)) {
    return route.fulfill({ contentType: "text/javascript", body: path === "/host.js" ? hostModule : 'export * from "/host.js";' });
  }
  const file = path.startsWith(base) ? join(plugin, path.slice(base.length)) : join(host, path);
  try {
    await route.fulfill({ path: file });
  } catch {
    await route.fulfill({ status: 404 });
  }
}

for (const width of [320, 390, 1280]) {
  test(`settings, navigation and isolated character editing at ${width}px`, async t => {
    const mobile = width < 768;
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await page.route("**/*", intercept);
    await page.goto("http://localhost/");
    await page.waitForFunction(() => window.showChatuSettingsPanel);
    await page.evaluate(() => window.showChatuSettingsPanel());
    const go = tab => page.click(mobile ? `#ch-dock [data-open="${tab}"]` : `.st-chatu8-nav-link[data-tab="${tab}"]`);
    const switchChat = (id, group) => page.evaluate(([id, group]) => window.openTestChat(id, group), [id, group]);
    const input = page.locator(".st-chatu8-confirm-backdrop input");
    await go("character");
    await page.click("#character_new");
    await input.fill("River");
    await input.press("Enter");
    await page.fill("#char_characterTraits", "silver hair");
    await page.click("#ch-enable-current");
    await page.waitForSelector('#ch-character-status[data-state="saved"]');
    assert.equal(await page.inputValue("#character_enable_list"), "River");
    assert.equal(await page.evaluate(() => JSON.stringify(SillyTavern.getContext().extensionSettings).includes("silver hair")), false);
    await switchChat("second");
    assert.equal(await page.inputValue("#char_characterTraits"), "");
    assert.equal(await page.inputValue("#character_enable_list"), "");
    await page.click("#character_new");
    await input.fill("interrupted");
    await switchChat("first");
    assert.equal(await input.count(), 0);
    assert.equal(await page.inputValue("#char_characterTraits"), "silver hair");
    assert.equal(await page.isChecked("#ch-enable-current"), true);
    await switchChat("third", "group");
    assert.equal(await page.inputValue("#char_characterTraits"), "");
    await switchChat(null);
    assert.equal(await page.isVisible("#ch-character-empty"), true);
    assert.equal(await page.isVisible("#char_characterTraits"), false);
    await page.click("#ch-search-open");
    await page.fill("#ch-search-input", "种子");
    await page.press("#ch-search-input", "Enter");
    assert.equal(await page.isVisible("#runninghub_seed"), true);
    await go("main");
    await page.selectOption("#mode", "novelai");
    await go(mobile ? "backend" : "novelai");
    assert.equal(await page.isVisible("#st-chatu8-tab-novelai"), true);
    await page.click("#ch-settings-modal-close");
    assert.deepEqual(errors, []);
  });
}
