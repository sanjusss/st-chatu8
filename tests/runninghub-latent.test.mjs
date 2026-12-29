// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// RunningHub LATENT, mobile decoding and redraw regression tests. Aladdin Free Public License v9.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { bindLatentSeed, bindLatentTest, checkLatentDecoder, chooseOutput, decodeLatent, isLatent, latentMode, latentNodeIds, nextLatentSeed, parseLatent } from "../runninghub-latent.js";
import { renderLatent } from "../latent/decoder.js";

const asset = name => readFile(new URL("../latent/" + name, import.meta.url));

// index.js is the shipped bundle. Exercise its actual functions without loading
// the host's unrelated extension imports or contacting a paid backend.
const bundle = await readFile(new URL("../index.js", import.meta.url), "utf8");
function section(from, until) {
  const start = bundle.indexOf(from);
  const end = bundle.indexOf(until, start);
  assert.ok(start >= 0 && end > start, from);
  return bundle.slice(start, end);
}

function fixture(dtype = "F32", shape = [1, 16, 1, 4, 5], prompt = "test") {
  const length = shape.reduce((product, dim) => product * dim, 1);
  const data = dtype === "F32" ? new Float32Array(length) : new Uint16Array(length);
  data[0] = { F32: -1.5, F16: 0xbe00, BF16: 0xbfc0 }[dtype];
  const json = JSON.stringify({
    __metadata__: { prompt, workflow: "{}" },
    latent_format_version_0: { dtype: "F32", shape: [0], data_offsets: [0, 0] },
    latent_tensor: { dtype, shape, data_offsets: [0, data.byteLength] }
  });
  const header = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 8) * 8));
  const bytes = new Uint8Array(8 + header.length + data.byteLength);
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 8);
  bytes.set(new Uint8Array(data.buffer), 8 + header.length);
  return bytes.buffer;
}

test("prefer SaveLatent over preview only in a LATENT workflow", async () => {
  const graph = JSON.parse(await asset("anima-api.json"));
  const ids = latentNodeIds(graph);
  assert.deepEqual(ids, ["11"]);
  const preview = { url: "/preview.png" };
  const result = { url: "/result?signature=xyz", nodeId: 11 };
  assert.equal(chooseOutput([preview, result], ids), result);
  assert.equal(chooseOutput([preview, result], []), preview);
  assert.deepEqual(latentNodeIds({ 11: { class_type: "SaveLatent", mode: 4 } }), []);
  assert.equal(isLatent({ url: "/a.LATENT?signature=123" }, new ArrayBuffer(0)), true);
  assert.equal(isLatent({ outputType: "latent" }, new ArrayBuffer(0)), true);
  assert.equal(isLatent(result, fixture()), true);
  assert.equal(isLatent(preview, Uint8Array.of(80, 75, 3, 4).buffer), false);
});

test("each Anima run submits its own seed, respecting fixed seeds and linked nodes", async () => {
  const { build, extract } = runInNewContext(
    section("function buildRunningHubWorkflow(", "async function generateRunningHubImage(") +
      "({ build: buildRunningHubWorkflow, extract: extractNodeInfoListFromWorkflow })",
    { latentNodeIds, nextLatentSeed }
  );
  const graph = JSON.parse(await asset("anima-api.json"));
  function request(seed) {
    const template = JSON.stringify(graph);
    const { promptObj, seedUsed } = build(template, "cat", "blur", { seed });
    const list = extract(template, promptObj);
    const submitted = bindLatentSeed(promptObj, latentNodeIds(promptObj), list, seedUsed)?.fieldValue;
    const seeds = list.filter(item => item.nodeId === "8" && item.fieldName === "seed");
    assert.equal(seeds.length, submitted == null ? 0 : 1);
    assert.equal(submitted, seeds[0]?.fieldValue);
    if (submitted != null) assert.equal(submitted, seedUsed);
    return submitted;
  }
  const first = request("-1");
  assert.notEqual(request("-1"), first);
  assert.equal(request("42"), 42);
  assert.equal(request(0), 0);
  graph["8"].inputs.seed = 42;
  assert.equal(request("123"), 123);
  assert.notEqual(request("-1"), request("-1"));
  graph["8"].inputs.seed = ["12", 0];
  assert.equal(request("-1"), undefined);
});

test("manual RunningHub redraw skips stale cache, automatic restore stays local", async () => {
  const requests = [];
  const responses = new Set();
  const listeners = {};
  const attrs = new Set();
  const button = {
    dataset: { link: "cat", requestId: "same" }, style: { setProperty() {} },
    hasAttribute: key => attrs.has(key), setAttribute: key => attrs.add(key),
    removeAttribute: key => attrs.delete(key), matches: () => true
  };
  const events = {
    on: (_, handler) => responses.add(handler),
    removeListener: (_, handler) => responses.delete(handler),
    emit(type, data) {
      if (type === "request") requests.push(data);
      else for (const handler of responses) handler(data);
    }
  };
  // The first same-tag placeholder is empty. A second one has the visible image.
  const spans = [{ querySelector: () => null }, { previousElementSibling: button, querySelector: () => ({}) }];
  const displayed = [];
  const noop = () => {};
  const trigger = runInNewContext(
    section("function _chatu8RespDedupEnabled(", "function createAndShowImage(") +
    section("var _showImagePreview, _chatu8PendingImageRespHandlers", "// utils/iframe/placeholder.js") +
    "init_generation(); triggerGeneration;",
    {
      __esm: setup => Object.values(setup)[0],
      init_config: noop, init_utils: noop, init_utils2: noop, init_dialogs: noop,
      init_generation_status: noop, init_database: noop,
      extensionName: "test", extension_settings56: { test: { mode: "runninghub" } },
      document: {
        querySelector: () => spans[0],
        querySelectorAll: selector => selector === "iframe" ? [] : selector.startsWith("span") ? spans : [button]
      },
      window: { addEventListener(type, handler) { listeners[type] = handler; } },
      normalizePromptTag: value => value, addLog: noop, console: { log: noop, error: assert.fail },
      isGenerating: () => false, startGenerating: noop, stopGenerating: noop,
      getItemImg: async () => ["cached"],
      createAndShowImage: (_, src) => displayed.push(src),
      EventType: { GENERATE_IMAGE_REQUEST: "request", GENERATE_IMAGE_RESPONSE: "response" },
      eventSource27: events
    }
  );
  trigger(button, "auto");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0);
  assert.deepEqual(displayed, ["cached"]);
  trigger(button, "mount");
  assert.equal(requests.length, 0);
  for (let n = 1; n <= 3; n++) {
    trigger(button);
    trigger(button); // A native dblclick can follow two synthesized taps.
    assert.equal(requests.length, n);
    assert.equal(responses.size, 1);
    listeners.pagehide({ persisted: true });
    events.emit("response", { id: "same", success: true, imageData: "new" + n });
    assert.equal(responses.size, 0);
    assert.equal(displayed.at(-1), "new" + n);
    assert.equal(button.hasAttribute("data-loading"), false);
  }
});

test("auto prefers eco on iOS, and explicit choices always win", () => {
  for (const choice of [undefined, "auto"]) {
    assert.equal(latentMode(choice, true), "eco");
    assert.equal(latentMode(choice, false), "quality");
  }
  assert.equal(latentMode("quality", true), "quality");
  assert.equal(latentMode("eco", false), "eco");
});

test("opening settings shows the automatic choice and preserves explicit overrides", t => {
  const mode = { options: [{}] };
  globalThis.document = { getElementById: id => id === "runninghub_latent_mode" ? mode : null };
  t.after(() => { delete globalThis.document; });
  const settings = {};
  const save = t.mock.fn();
  bindLatentTest(settings, true, save);
  assert.equal(mode.value, "auto");
  assert.match(mode.options[0].textContent, /省电/);
  mode.value = "quality";
  mode.onchange();
  assert.equal(settings.runninghub_latent_mode, "quality");
  bindLatentTest(settings, true, save);
  assert.equal(mode.value, "quality");
  assert.equal(save.mock.callCount(), 1);
});

test("read image tensors only, in ComfyUI channel order", () => {
  for (const type of ["F16", "BF16", "F32"]) {
    const parsed = parseLatent(fixture(type));
    assert.equal(parsed.width, 5);
    assert.equal(parsed.height, 4);
    assert.equal(parsed.samples[0], -1.5);
    assert.equal(parsed.samples.buffer.byteLength, 320 * 4);
  }
  assert.throws(() => parseLatent(fixture().slice(0, -1)), /不完整/);
  assert.throws(() => parseLatent(fixture("F32", [1, 16, 2, 2, 5])), /单张/);
  assert.throws(() => parseLatent(fixture("F32", [1, 16, 1, 512, 128])), /尺寸/);
  const bad = fixture();
  new DataView(bad).setFloat32(bad.byteLength - 4, NaN, true);
  assert.throws(() => parseLatent(bad), /非有限/);
});

test("read the requested sampler's seed only from optional API prompt metadata", () => {
  const sample = prompt => fixture("F32", [1, 16, 1, 4, 5], prompt);
  const data = sample(JSON.stringify({
    "7": { class_type: "CLIPTextEncode", inputs: { text: "private" } },
    "8": { class_type: "KSampler", inputs: { seed: 0 } },
    "9": { class_type: "KSampler", inputs: { seed: ["10", 0] } }
  }));
  const parsed = parseLatent(data, "8");
  assert.equal(parsed.seed, "0");
  assert.equal(parsed.prompt, undefined);
  assert.equal(parseLatent(data, "9").seed, undefined);
  assert.equal(parseLatent(data).seed, undefined);
  assert.equal(parseLatent(sample("invalid metadata"), "8").seed, undefined);
});

test("bundled WASM decoder produces 8x opaque RGB and crops the last tile", async () => {
  checkLatentDecoder();
  const width = 33, height = 4;
  const steps = [];
  const pixels = await renderLatent({
    width, height, samples: new Float32Array(width * height * 16),
    model: new Uint8Array(await asset("taew2_1.onnx")),
    wasm: new Uint8Array(await asset("vendor/ort-wasm-simd-threaded.wasm"))
  }, (i, count) => steps.push([i, count]));
  assert.deepEqual(steps, [[1, 2], [2, 2]]);
  assert.equal(pixels.length, width * height * 8 * 8 * 4);
  for (let i = 3; i < pixels.length; i += 4) assert.equal(pixels[i], 255);
  assert.ok(new Set(pixels).size > 50);
});

test("queued eco jobs stay local, respect the gap and run in a hidden WebView", { timeout: 15000 }, async t => {
  const loads = [];
  t.mock.method(globalThis, "fetch", async url => {
    const name = url.split("/latent/").pop();
    loads.push(name);
    return new Response(await asset(name));
  });
  // Exercise the page fallback without a browser or a real user's latent.
  const frames = [];
  globalThis.ImageData = class {
    constructor(pixels, width, height) {
      assert.equal(width, 320);
      assert.equal(height, 64);
      assert.equal(pixels.length, width * height * 4);
      assert.equal(pixels.at(-1), 255);
      frames.push(pixels);
    }
  };
  globalThis.document = {
    hidden: true,
    visibilityState: "hidden",
    createElement: () => ({
      getContext: () => ({ putImageData() {} }),
      toBlob: (callback, type) => callback(new Blob(["test"], { type }))
    })
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.ImageData;
  });
  const buffer = fixture("F32", [1, 16, 1, 8, 40]);
  const steps = [];
  const other = fixture("F32", [1, 16, 1, 8, 40], "second");
  const changedMetadata = fixture("F32", [1, 16, 1, 8, 40], "another header");
  for (const data of [other, changedMetadata]) new Float32Array(data, data.byteLength - 16 * 8 * 40 * 4).fill(2);
  const inputs = [];
  const render = (data, signal, jpeg) => decodeLatent(data, signal, n => steps.push(n), {
    mode: "eco", jpeg, onInput: (id, repeated) => inputs.push({ id, repeated })
  });
  const abort = new AbortController();
  const first = render(buffer);
  const cancelled = render(buffer, abort.signal);
  const second = render(other, undefined, true);
  abort.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal((await first).type, "image/png");
  const start = performance.now();
  assert.equal((await second).type, "image/jpeg");
  assert.ok(performance.now() - start >= 1900);
  await render(changedMetadata);
  assert.notDeepEqual(frames[0], frames[1]);
  assert.deepEqual(frames[1], frames[2]);
  assert.deepEqual(inputs.map(x => x.repeated), [false, false, true]);
  assert.notEqual(inputs[0].id, inputs[1].id);
  assert.equal(inputs[1].id, inputs[2].id);
  assert.deepEqual(steps, [1, 2, 1, 2, 1, 2]);
  assert.equal(loads.filter(name => name === "anima-mobile.onnx").length, 3);
  assert.ok(!loads.includes("taew2_1.onnx"));
});
