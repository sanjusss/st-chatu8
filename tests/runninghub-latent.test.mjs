// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-31
// RunningHub LATENT, dual mobile decoding (Anima 16ch / MiniMax-H3 24ch) and redraw regression tests. Aladdin Free Public License v9.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { bindLatentSeed, bindLatentTest, checkLatentDecoder, chooseOutput, decodeLatent, isLatent, latentCanvasSize, latentNodeIds, nextLatentSeed, parseLatent } from "../runninghub-latent.js";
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

test("each Anima and MiniMax-H3 run submits its own seed and scales H3 LATENT canvas 2x", async () => {
  const { build, extract } = runInNewContext(
    section("function buildRunningHubWorkflow(", "async function generateRunningHubImage(") +
      "({ build: buildRunningHubWorkflow, extract: extractNodeInfoListFromWorkflow })",
    { latentCanvasSize, latentNodeIds, nextLatentSeed }
  );
  const graph = JSON.parse(await asset("anima-api.json"));
  function request(seed, tpl = graph, extra = {}) {
    const template = JSON.stringify(tpl);
    const { promptObj, seedUsed, canvasWidth, canvasHeight, canvasScaled } = build(template, "cat", "blur", { seed, ...extra });
    const list = extract(template, promptObj);
    const submitted = bindLatentSeed(promptObj, latentNodeIds(promptObj), list, seedUsed)?.fieldValue;
    const seeds = list.filter(item => item.nodeId === "8" && item.fieldName === "seed");
    assert.equal(seeds.length, submitted == null ? 0 : 1);
    assert.equal(submitted, seeds[0]?.fieldValue);
    if (submitted != null) assert.equal(submitted, seedUsed);
    return { submitted, list, canvasWidth, canvasHeight, canvasScaled };
  }
  const first = request("-1").submitted;
  assert.notEqual(request("-1").submitted, first);
  assert.equal(request("42").submitted, 42);
  assert.equal(request(0).submitted, 0);
  graph["8"].inputs.seed = 42;
  assert.equal(request("123").submitted, 123);
  assert.notEqual(request("-1").submitted, request("-1").submitted);
  graph["8"].inputs.seed = ["12", 0];
  assert.equal(request("-1").submitted, undefined);

  const h3 = JSON.parse(await asset("h3-api.json"));
  assert.deepEqual(latentNodeIds(h3), ["11"]);
  const h3Run = request("-1", h3, { width: 1024, height: 1024 });
  assert.equal(h3Run.canvasScaled, true);
  assert.equal(h3Run.canvasWidth, 2048);
  assert.equal(h3Run.canvasHeight, 2048);
  assert.equal(h3Run.list.find(x => x.nodeId === "7" && x.fieldName === "width")?.fieldValue, 2048);
  assert.equal(h3Run.list.find(x => x.nodeId === "7" && x.fieldName === "height")?.fieldValue, 2048);
  assert.equal(h3Run.list.find(x => x.nodeId === "7" && x.fieldName === "prompt")?.fieldValue, "cat");
  assert.equal(h3Run.list.some(x => x.nodeId === "12" || x.nodeId === "13" || x.nodeId === "14"), false);
  const h3Portrait = request("77", h3, { width: 832, height: 1216 });
  assert.equal(h3Portrait.canvasWidth, 1664);
  assert.equal(h3Portrait.canvasHeight, 2432);
  assert.equal(h3Portrait.submitted, 77);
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

test("latentCanvasSize scales MiniMax-H3 SaveLatent workflows 2x snapped to 32, sanitizes invalid dimensions, and leaves Anima/VAE untouched", async () => {
  const anima = JSON.parse(await asset("anima-api.json"));
  const h3 = JSON.parse(await asset("h3-api.json"));
  assert.deepEqual(latentCanvasSize(anima, 1024, 1024), { width: 1024, height: 1024, scaled: false });
  assert.deepEqual(latentCanvasSize(anima, -512, Infinity), { width: 1024, height: 1024, scaled: false });
  assert.deepEqual(latentCanvasSize(anima, 1024.7, "832"), { width: 1025, height: 832, scaled: false });
  assert.deepEqual(latentCanvasSize(h3, 1024, 1024), { width: 2048, height: 2048, scaled: true });
  assert.deepEqual(latentCanvasSize(h3, 832, 1216), { width: 1664, height: 2432, scaled: true });
  assert.deepEqual(latentCanvasSize(h3, -512, Infinity), { width: 2048, height: 2048, scaled: true });
  assert.deepEqual(latentCanvasSize(h3, 2048, 2048), { width: 4096, height: 4096, scaled: true });
  assert.deepEqual(latentCanvasSize(h3, 3000, 3000), { width: 4096, height: 4096, scaled: true });
  const h3Vae = { ...h3 };
  delete h3Vae["11"];
  assert.deepEqual(latentCanvasSize(h3Vae, 2048, 2048), { width: 2048, height: 2048, scaled: false });
});

test("bindLatentTest wires offline preview controls without mode dropdown", t => {
  const els = {
    runninghub_latent_file: {},
    runninghub_latent_status: { textContent: "" },
    runninghub_latent_preview: { hidden: false, removeAttribute() {} },
    runninghub_latent_clear: { style: {} }
  };
  globalThis.document = { getElementById: id => els[id] || null };
  t.after(() => { delete globalThis.document; });
  bindLatentTest();
  assert.equal(typeof els.runninghub_latent_file.onchange, "function");
  assert.equal(typeof els.runninghub_latent_clear.onclick, "function");
  els.runninghub_latent_clear.onclick();
  assert.equal(els.runninghub_latent_preview.hidden, true);
  assert.equal(els.runninghub_latent_clear.style.display, "none");
});

test("read Anima 16ch and MiniMax-H3 24ch image tensors only, in ComfyUI channel order", () => {
  for (const [channels, modelName, label] of [
    [16, "anima-mobile.onnx", "Anima"],
    [24, "h3-mobile.onnx", "MiniMax-H3"]
  ]) {
    for (const type of ["F16", "BF16", "F32"]) {
      const parsed = parseLatent(fixture(type, [1, channels, 1, 4, 5]));
      assert.equal(parsed.width, 5);
      assert.equal(parsed.height, 4);
      assert.equal(parsed.channels, channels);
      assert.equal(parsed.modelName, modelName);
      assert.equal(parsed.label, label);
      assert.equal(parsed.samples[0], -1.5);
      assert.equal(parsed.samples.buffer.byteLength, channels * 20 * 4);
    }
  }
  assert.throws(() => parseLatent(fixture().slice(0, -1)), /不完整/);
  assert.throws(() => parseLatent(fixture("F32", [1, 16, 2, 2, 5])), /单张/);
  assert.throws(() => parseLatent(fixture("F32", [1, 24, 2, 2, 5])), /单张/);
  assert.throws(() => parseLatent(fixture("F32", [1, 32, 1, 4, 5])), /16 通道.*24 通道/);
  assert.throws(() => parseLatent(fixture("F32", [1, "toString", 1, 4, 5])), /16 通道.*24 通道/);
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

test("bundled mobile WASM decoders produce 8x opaque RGB for Anima (16ch) and MiniMax-H3 (24ch) and crop the last tile", async () => {
  checkLatentDecoder();
  const width = 33, height = 4;
  const wasm = new Uint8Array(await asset("vendor/ort-wasm-simd-threaded.wasm"));
  for (const [channels, modelFile] of [
    [16, "anima-mobile.onnx"],
    [24, "h3-mobile.onnx"]
  ]) {
    const steps = [];
    const samples = new Float32Array(width * height * channels);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * 0.17) * 1.2;
    const pixels = await renderLatent({
      width, height, channels, samples,
      model: new Uint8Array(await asset(modelFile)),
      wasm
    }, (i, count) => steps.push([i, count]));
    assert.deepEqual(steps, [[1, 2], [2, 2]]);
    assert.equal(pixels.length, width * height * 8 * 8 * 4);
    for (let i = 3; i < pixels.length; i += 4) assert.equal(pixels[i], 255);
    assert.ok(new Set(pixels).size > 50, modelFile);
  }
});

test("queued low-power jobs auto-route 16ch Anima and 24ch MiniMax-H3, respect the gap and run in a hidden WebView", { timeout: 20000 }, async t => {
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
  const animaBuf = fixture("F32", [1, 16, 1, 8, 40]);
  const steps = [];
  const h3Buf = fixture("F32", [1, 24, 1, 8, 40], "second");
  const h3SameTensor = fixture("F32", [1, 24, 1, 8, 40], "another header");
  for (const data of [h3Buf, h3SameTensor]) new Float32Array(data, data.byteLength - 24 * 8 * 40 * 4).fill(1.5);
  const inputs = [];
  const render = (data, signal, jpeg) => decodeLatent(data, signal, (n, _c, label) => steps.push([n, label]), {
    jpeg, onInput: (id, repeated, _seed, label) => inputs.push({ id, repeated, label })
  });
  const abort = new AbortController();
  const first = render(animaBuf);
  const cancelled = render(animaBuf, abort.signal);
  const second = render(h3Buf, undefined, true);
  abort.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal((await first).type, "image/png");
  const start = performance.now();
  assert.equal((await second).type, "image/jpeg");
  assert.ok(performance.now() - start >= 1900);
  await render(h3SameTensor);
  assert.notDeepEqual(frames[0], frames[1]);
  assert.deepEqual(frames[1], frames[2]);
  assert.deepEqual(inputs.map(x => x.repeated), [false, false, true]);
  assert.deepEqual(inputs.map(x => x.label), ["Anima", "MiniMax-H3", "MiniMax-H3"]);
  assert.notEqual(inputs[0].id, inputs[1].id);
  assert.equal(inputs[1].id, inputs[2].id);
  assert.deepEqual(steps, [[1, "Anima"], [2, "Anima"], [1, "MiniMax-H3"], [2, "MiniMax-H3"], [1, "MiniMax-H3"], [2, "MiniMax-H3"]]);
  assert.equal(loads.filter(name => name === "anima-mobile.onnx").length, 1);
  assert.equal(loads.filter(name => name === "h3-mobile.onnx").length, 2);
  assert.ok(!loads.includes("taew2_1.onnx"));
});

test("RunningHub quality preset selects sync from settings instead of staying on the first option", async () => {
  const html = await readFile(new URL("../html/settings/runninghub.html", import.meta.url), "utf8");
  const selectOptions = id => {
    const match = html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`));
    assert.ok(match, id);
    return [...match[0].matchAll(/<option value="([^"]*)"/g)].map(item => item[1]);
  };
  const aqtOptions = selectOptions("AQT_runninghub");
  const ucpOptions = selectOptions("UCP_runninghub");
  const aqtDefault = bundle.match(/AQT_runninghub:\s*"([^"]*)"/)?.[1];
  const ucpDefault = bundle.match(/UCP_runninghub:\s*"([^"]*)"/)?.[1];
  assert.ok(aqtDefault && aqtOptions.includes(aqtDefault));
  assert.ok(ucpDefault && ucpOptions.includes(ucpDefault));
  assert.equal(ucpOptions[0], "");

  const syncSnippet = section('    const mainKeys = [', '    if (settings2.comfyui_max_concurrency)');
  const elements = {
    AQT_runninghub: { value: aqtOptions[0] },
    UCP_runninghub: { value: ucpOptions[0] }
  };
  const sync = settings2 => runInNewContext(syncSnippet, {
    settings2,
    document: { getElementById: id => elements[id] || null }
  });

  sync({ AQT_runninghub: aqtDefault, UCP_runninghub: ucpDefault });
  assert.equal(elements.AQT_runninghub.value, aqtDefault);
  assert.equal(elements.UCP_runninghub.value, ucpDefault);

  sync({ AQT_runninghub: "", UCP_runninghub: "" });
  assert.equal(elements.AQT_runninghub.value, "");
  assert.equal(elements.UCP_runninghub.value, "");
});

test("IndexedDB setItemImg tail phase preserves updated index, concurrent writes and deletions", async () => {
  let storedMeta = {
    md5_a: {
      images: [{ uuid: "old-1", thumbnail_uuid: "t-old-1", date: 1000, size: 10, thumbnail_size: 4 }],
      index: 0,
      change: "old-tag",
      video: "",
      activeMode: "image"
    }
  };
  const blobs = new Map();
  const pendingTails = [];
  let nextUuid = 0;
  let now = 2000;
  const FakeDate = class { getTime() { return ++now; } };
  const sandbox = {
    Date: FakeDate,
    window: {},
    extensionName: "test",
    extension_settings: { test: { jiuguanchucun: "false", jiuguanStorage: {} } },
    CryptoJS: { MD5: tag => ({ toString: () => `md5_${tag}` }) },
    generateUUID: () => `u-${++nextUuid}`,
    base64ToArrayBuffer: str => Uint8Array.from(Buffer.from(str, "base64")).buffer,
    createThumbnailFromBuffer: async () => ({ arrayBuffer: async () => Uint8Array.of(1, 2, 3, 4, 5).buffer }),
    createThumbnailFromVideo: async () => ({ arrayBuffer: async () => Uint8Array.of(1, 2).buffer }),
    storeReadWrite: async rec => { blobs.set(rec.id, rec.data); },
    // Return a fresh clone on every read (simulates disabled/expired metadataCache).
    getMetadata: async () => JSON.parse(JSON.stringify(storedMeta)),
    setMetadata: async next => { storedMeta = JSON.parse(JSON.stringify(next)); },
    isTailEnabled: () => true,
    tailStep: async () => {},
    tailEnqueue: (_name, fn) => { pendingTails.push(fn); return pendingTails.length; },
    scheduleSettingsSave: () => {},
    flushSettingsSave: () => {},
    updateStegoImage: async () => {},
    console: { log() {}, error: assert.fail }
  };
  const setItemImg = runInNewContext(
    section("async function getMergedAndSortedImages(", "function createThumbnailFromBuffer(") +
    section("async function setItemImg(", "function awaitIdbRequest(") +
    "setItemImg;",
    sandbox
  );

  // Case 1 & 2: Redraw an existing tag, then simulate concurrent updates before tail runs.
  await setItemImg("a", "data:image/png;base64,QUJD", { change: "new-tag" });
  assert.equal(storedMeta.md5_a.images.length, 2);
  assert.equal(storedMeta.md5_a.index, 1);
  assert.equal(pendingTails.length, 1);

  storedMeta.md5_b = {
    images: [{ uuid: "other-1", date: 1500, size: 8, thumbnail_size: 3 }],
    index: 0,
    change: "other-tag",
    video: "",
    activeMode: "image"
  };
  storedMeta.md5_a.change = "edited-during-tail";

  await pendingTails.shift()({ signal: null });
  assert.equal(storedMeta.md5_a.index, 1);
  assert.equal(storedMeta.md5_a.change, "edited-during-tail");
  assert.equal(storedMeta.md5_a.images[1].thumbnail_size, 5);
  assert.ok(storedMeta.md5_b);

  // Case 3: Image deleted before its tail finishes must not be resurrected.
  await setItemImg("a", "data:image/png;base64,REVF", { change: "third-tag" });
  assert.equal(storedMeta.md5_a.images.length, 3);
  const thirdUuid = storedMeta.md5_a.images[2].uuid;
  storedMeta.md5_a.images = storedMeta.md5_a.images.filter(img => img.uuid !== thirdUuid);
  storedMeta.md5_a.index = 1;

  await pendingTails.shift()({ signal: null });
  assert.equal(storedMeta.md5_a.images.length, 2);
  assert.equal(storedMeta.md5_a.images.some(img => img.uuid === thirdUuid), false);
  assert.equal(storedMeta.md5_a.index, 1);
});

test("RunningHub fetch and retry helpers recover from Load failed, background suspension, and non-JSON create errors", async () => {
  const listeners = new Set();
  const doc = {
    visibilityState: "visible",
    addEventListener(type, fn) {
      if (type === "visibilitychange") listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "visibilitychange") listeners.delete(fn);
    },
    setVisibility(state) {
      this.visibilityState = state;
      for (const fn of [...listeners]) fn();
    }
  };
  let fetchImpl = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  const helpers = runInNewContext(
    section("async function runningHubFetch(", "async function runningHubCancelRemote(") +
    "({ runningHubFetch, runningHubCreateWorkflowTask, runningHubReadWithRetry, formatRunningHubRetryMessage });",
    {
      fetch: (...args) => fetchImpl(...args),
      AbortController,
      Response,
      TextDecoder,
      setTimeout,
      clearTimeout,
      document: doc
    }
  );

  // 1. Recover from WebKit "Load failed" (including mid-body stream drop) and preserve Content-Type.
  let calls = 0;
  fetchImpl = async () => {
    calls++;
    if (calls === 1) throw new TypeError("Load failed");
    if (calls === 2) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "image/png" }),
        arrayBuffer: async () => { throw new TypeError("Load failed"); }
      };
    }
    return new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "content-type": "image/png" }
    });
  };
  const retryLogs = [];
  const res = await helpers.runningHubReadWithRetry(
    () => helpers.runningHubFetch("https://cdn.example/out.png", { cache: "no-store" }, 5000),
    {
      delays: [1, 1],
      maxAttempts: 4,
      stage: "下载结果",
      onRetry: (err, info) => retryLogs.push(helpers.formatRunningHubRetryMessage("[RunningHub]", err, info))
    }
  );
  assert.equal(calls, 3);
  assert.equal(retryLogs.length, 2);
  assert.match(retryLogs[0], /\[下载结果\].*Load failed/);
  const blob = await res.blob();
  assert.equal(blob.type, "image/png");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array([137, 80, 78, 71]));

  // 2. Unrecoverable 403/404 fails immediately without retrying.
  let forbiddenCalls = 0;
  fetchImpl = async () => {
    forbiddenCalls++;
    return new Response("expired", { status: 403 });
  };
  await assert.rejects(
    helpers.runningHubReadWithRetry(
      () => helpers.runningHubFetch("https://cdn.example/expired.png", {}, 5000),
      { delays: [1, 1], maxAttempts: 4 }
    ),
    /RunningHub HTTP 403/
  );
  assert.equal(forbiddenCalls, 1);

  // 3. Background suspension ("hidden") waits for visibilitychange instead of failing while suspended.
  doc.visibilityState = "hidden";
  let bgCalls = 0;
  const bgEvents = [];
  fetchImpl = async () => {
    bgCalls++;
    if (doc.visibilityState === "hidden") throw new TypeError("Load failed");
    return new Response(JSON.stringify({ status: "SUCCESS" }), { status: 200 });
  };
  const bgPromise = helpers.runningHubReadWithRetry(
    async () => (await helpers.runningHubFetch("https://www.runninghub.ai/openapi/v2/query", { method: "POST" }, 5000)).json(),
    {
      delays: [1],
      maxAttempts: 2,
      maxHiddenWaitMs: 5000,
      stage: "轮询状态",
      onRetry: (_err, info) => {
        bgEvents.push(info);
        if (info.waitingForVisible) {
          setTimeout(() => doc.setVisibility("visible"), 5);
        }
      }
    }
  );
  assert.deepEqual(await bgPromise, { status: "SUCCESS" });
  assert.equal(bgCalls, 3);
  assert.equal(bgEvents.some(info => info.waitingForVisible), true);
  assert.equal(listeners.size, 0);

  // 4. AbortSignal cancels immediately while waiting for visibilitychange and cleans up listener.
  doc.visibilityState = "hidden";
  const cancelController = new AbortController();
  fetchImpl = async () => { throw new TypeError("Load failed"); };
  await assert.rejects(
    helpers.runningHubReadWithRetry(
      () => helpers.runningHubFetch("https://cdn.example/out.png", { signal: cancelController.signal }, 5000),
      {
        signal: cancelController.signal,
        delays: [1],
        maxAttempts: 2,
        maxHiddenWaitMs: 5000,
        onRetry: (_err, info) => {
          if (info.waitingForVisible) {
            setTimeout(() => cancelController.abort(new Error("任务已取消")), 5);
          }
        }
      }
    ),
    /任务已取消/
  );
  assert.equal(listeners.size, 0);
  doc.visibilityState = "visible";

  // 5. Create task helper keeps structured JSON errors (e.g. TASK_QUEUE_MAXED on HTTP 429) and turns HTML 502 into HTTP error.
  fetchImpl = async () => new Response(JSON.stringify({ code: 421, msg: "TASK_QUEUE_MAXED" }), {
    status: 429,
    headers: { "content-type": "application/json" }
  });
  assert.deepEqual(
    await helpers.runningHubCreateWorkflowTask("wf-1", "key", { nodeInfoList: [] }, undefined, 5000),
    { code: 421, msg: "TASK_QUEUE_MAXED" }
  );

  fetchImpl = async () => new Response("<html>502 Bad Gateway</html>", { status: 502 });
  await assert.rejects(
    helpers.runningHubCreateWorkflowTask("wf-1", "key", { nodeInfoList: [] }, undefined, 5000),
    /RunningHub HTTP 502/
  );

  // 6. Timeout produces clean timeout error even if underlying fetch rejects with AbortError.
  fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
    opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" })), { once: true });
  });
  await assert.rejects(
    helpers.runningHubFetch("https://cdn.example/slow.png", {}, 15),
    /RunningHub 请求超时/
  );
});

test("generateRunningHubImage retries output downloads on Load failed and tags error stages", async () => {
  const imageSection = section("async function generateRunningHubImage(", "async function runninghubgenerate(");
  const videoSection = section("async function generateRunningHubRefVideo(", "var UPLOAD_CACHE_EXPIRY_MS;");
  assert.equal(imageSection.includes("await fetch(outputUrl"), false);
  assert.equal(videoSection.includes("await fetch(outputUrl"), false);

  const logs = [];
  const toasts = [];
  let leaseReleased = 0;
  let downloadCalls = 0;
  const runScenario = async (downloadHandler) => {
    logs.length = 0;
    toasts.length = 0;
    leaseReleased = 0;
    downloadCalls = 0;
    const schedulerCode = section("async function runningHubFetch(", "async function runningHubCancelRemote(");
    const fn = runInNewContext(
      schedulerCode + "\n" +
      imageSection.replace("sleep(2e3)", "sleep(1)")
        .replace(/runningHubReadWithRetry\(/g, "runningHubReadWithRetryFast(") +
      "\nfunction runningHubReadWithRetryFast(op, opts = {}) { return runningHubReadWithRetry(op, { ...opts, delays: [1, 1], maxAttempts: 3 }); }\ngenerateRunningHubImage;",
      {
        fetch: async (url) => {
          if (url.includes("/openapi/v2/run/workflow/")) {
            return new Response(JSON.stringify({ taskId: "rh-task-1" }), { status: 200 });
          }
          if (url.includes("/openapi/v2/query")) {
            return new Response(JSON.stringify({
              status: "SUCCESS",
              results: [{ url: "https://cdn.example/result.png", outputType: "png", nodeId: "11" }],
              taskCostTime: 5,
              consumeCoins: 1
            }), { status: 200 });
          }
          downloadCalls++;
          return downloadHandler(downloadCalls);
        },
        AbortController,
        Response,
        Blob,
        TextDecoder,
        FileReader: class {
          readAsDataURL() {
            this.result = "data:image/png;base64,iVBORw0KGgo=";
            queueMicrotask(() => this.onloadend?.());
          }
        },
        Date,
        setTimeout,
        clearTimeout,
        performance,
        console: { log() {}, warn() {}, error() {} },
        TaskType: { RUNNINGHUB_IMG: "img", RUNNINGHUB_REF2VID: "ref2vid", RUNNINGHUB_IMG2VID: "img2vid" },
        TaskStatus: { QUEUED: "queued" },
        extensionName: "test",
        extension_settings53: {
          test: {
            runninghub_apiKey: "key-1",
            runninghub_workerid: "default",
            runninghub_workflowId: "wf-1",
            runninghub_worker: "{}",
            runninghub_seed: "-1",
            runninghub_width: "1024",
            runninghub_height: "1024",
            convertToJpegStorage: "false"
          }
        },
        getChatCharacters: () => ({}),
        clearLog: () => {},
        addLog: msg => logs.push(msg),
        taskQueue: {
          addTask: () => "local-task-1",
          isTaskInQueue: () => true,
          updateStatus: () => {},
          updateName: () => {},
          completeTask: () => {}
        },
        currentTaskId3: null,
        isPluginToastDisabled: () => false,
        toastr: { info() {}, success: m => toasts.push(m), warning: m => toasts.push(m), error: m => toasts.push(m) },
        extractAndStripPromptSize: text => ({ matched: false, text }),
        expandGenerationPrompts: async (link, change) => ({ link, change, negatives: "" }),
        getRandomYusheId: () => "default",
        resolvePromptTriggers: prompt => ({
          cleanedPrompt: prompt,
          effectivePresetLabel: "default",
          fixedPrompt: "",
          fixedPrompt_end: "",
          negativePrompt: "",
          isRandomHit: false,
          triggerSummaryText: ""
        }),
        applyChannelParamOverrides: settings => ({ settings, hasOverride: false, explicitKeys: new Set(), overriddenKeys: new Set(), summaryText: "" }),
        prompt_replace: async p => ({ modifiedPrompt: p, insertions: [] }),
        zhengmian: async (_a, p) => p,
        fumian: async () => "",
        buildRunningHubWorkflow: () => ({ promptObj: {}, seedUsed: 123, fixedSeed: false }),
        buildGenParams: (_ch, p) => p,
        eventSource24: { on() {}, off() {} },
        latentNodeIds: () => [],
        checkLatentDecoder: () => {},
        extractNodeInfoListFromWorkflow: () => [],
        bindLatentSeed: () => null,
        acquireRunningHubKey: async () => ({
          apiKey: "key-1",
          setRemoteTaskId() {},
          isCancelled: () => false,
          releaseKey: () => { leaseReleased++; }
        }),
        formatRunningHubApiError: () => "api error",
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
        chooseOutput: results => results[0],
        isLatent: () => false,
        recordImageGeneration: () => {},
        invalidateBalanceCache: () => {},
        recordKeyConsumption: () => {}
      }
    );
    return fn({ prompt: "cat", width: 1024, height: 1024, change: "" });
  };

  // Case A: Download fails twice with WebKit "Load failed" then succeeds on attempt 3.
  const ok = await runScenario(attempt => {
    if (attempt < 3) throw new TypeError("Load failed");
    return new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "content-type": "image/png" }
    });
  });
  assert.equal(downloadCalls, 3);
  assert.equal(leaseReleased, 1);
  assert.equal(ok.image, "data:image/png;base64,iVBORw0KGgo=");
  assert.ok(logs.some(line => line.includes("[下载结果]") && line.includes("Load failed") && line.includes("重试")));

  // Case B: Persistent download failure surfaces stage-tagged error and still releases key lease.
  await assert.rejects(
    runScenario(() => { throw new TypeError("Load failed"); }),
    /^Error: \[下载结果\] Load failed$|\[下载结果\] Load failed/
  );
  assert.equal(downloadCalls, 3);
  assert.equal(leaseReleased, 1);
  assert.ok(logs.some(line => line.includes("[RunningHub 错误] [下载结果] Load failed")));
});

test("switching between Anima and MiniMax-H3 profiles keeps each model bound to its own workflow ID and JSON", async () => {
  const animaJson = await asset("anima-api.json");
  const h3Json = await asset("h3-api.json");
  const syncCode = section("function syncProfileWorkflowSlot(", "function applyComfyuiProfile(");
  const elements = {
    runninghub_worker: { value: "" },
    runninghub_workflowId: { value: "" },
    runninghub_workerid: { options: [], value: "", add(opt) { this.options.push(opt); } }
  };
  const sync = runInNewContext(
    section("function addSelectOptionIfMissing(", "function syncProfileWorkflowSlot(") + syncCode + "syncProfileWorkflowSlot;",
    {
      document: { getElementById: id => elements[id] || null },
      Option: class { constructor(text, value) { this.text = text; this.value = value; } }
    }
  );
  const settings3 = {
    runninghub_workers: { "Anima LATENT 111": animaJson.toString("utf8") },
    runninghub_workflow_ids: { "Anima LATENT 111": "111", "MiniMax-H3 LATENT 222": "" },
    runninghub_workerid: "Anima LATENT 111",
    runninghub_worker: animaJson.toString("utf8"),
    runninghub_workflowId: "111"
  };
  const slot = {
    idField: "runninghub_workerid",
    contentField: "runninghub_worker",
    dictKey: "runninghub_workers",
    selectIds: ["runninghub_workerid"],
    textareaId: "runninghub_worker",
    workflowIdField: "runninghub_workflowId",
    workflowIdDictKey: "runninghub_workflow_ids",
    workflowIdInputId: "runninghub_workflowId"
  };

  // Switch to MiniMax-H3 profile (even if dict previously had an empty/stale ID).
  sync({
    runninghub_workerid: "MiniMax-H3 LATENT 222",
    runninghub_worker: h3Json.toString("utf8"),
    runninghub_workflowId: "222"
  }, settings3, slot);
  assert.equal(settings3.runninghub_workflow_ids["MiniMax-H3 LATENT 222"], "222");
  assert.equal(settings3.runninghub_workflowId, "222");
  assert.equal(elements.runninghub_workflowId.value, "222");
  assert.ok(settings3.runninghub_workers["MiniMax-H3 LATENT 222"].includes("MiniMaxH3ImageConditioning"));

  // Switch back to Anima profile; Anima keeps its own workflow ID 111 and MiniMax-H3 stays 222.
  sync({
    runninghub_workerid: "Anima LATENT 111",
    runninghub_worker: animaJson.toString("utf8"),
    runninghub_workflowId: "111"
  }, settings3, slot);
  assert.equal(settings3.runninghub_workflow_ids["Anima LATENT 111"], "111");
  assert.equal(settings3.runninghub_workflow_ids["MiniMax-H3 LATENT 222"], "222");
  assert.equal(settings3.runninghub_workflowId, "111");
  assert.equal(elements.runninghub_workflowId.value, "111");

  // Importing/switching a profile with updated JSON on an existing preset name MUST overwrite dict JSON,
  // and an explicit empty workflowId ("") MUST clear the bound ID instead of resurrecting the stale ID.
  const customJson = JSON.stringify({ "1": { class_type: "CustomImported" } });
  sync({
    runninghub_workerid: "Anima LATENT 111",
    runninghub_worker: customJson,
    runninghub_workflowId: ""
  }, settings3, slot);
  assert.equal(settings3.runninghub_workers["Anima LATENT 111"], customJson);
  assert.equal(settings3.runninghub_worker, customJson);
  assert.equal(settings3.runninghub_workflow_ids["Anima LATENT 111"], "");
  assert.equal(settings3.runninghub_workflowId, "");
  assert.equal(elements.runninghub_workflowId.value, "");
});

test("RunningHub profile lifecycle auto-saves edits, syncs fixed prompt preset, size custom state, rename/delete and summary", async () => {
  const animaJson = (await asset("anima-api.json")).toString("utf8");
  const h3Json = (await asset("h3-api.json")).toString("utf8");
  const profileKeysCode = section("var RUNNINGHUB_PROFILE_KEYS = [", "function getSettings3()");
  const profileHelpersCode =
    section("function ensureProfilesMap(", "function collectNovelaiProfile()") +
    section("function addSelectOptionIfMissing(", "function applyComfyuiProfile(") +
    section("function syncRunningHubSizeSelect(", "function syncSliders()") +
    section("function isPlainObject(", "function sanitizeFilename(") +
    section("function bindProfileBackendEvents(", "function initProfileControls(");

  const makeEl = (tagName, value = "", options = []) => ({
    tagName,
    value,
    options,
    get selectedIndex() { return this.options.findIndex(o => o.value === this.value); },
    set innerHTML(v) { if (v === "") this.options = []; },
    add(opt) { this.options.push(opt); },
    children: [],
    set textContent(v) { this._text = v === "" ? null : v; if (v === "") this.children = []; },
    get textContent() { return this._text ?? this.children.map(c => c.textContent).join(" | "); },
    appendChild(child) { this.children.push(child); }
  });
  const opt = value => ({ value, text: value, title: value });
  const elements = {
    runninghub_profile_id: makeEl("SELECT", "默认", [opt("默认")]),
    runninghub_workerid: makeEl("SELECT", "Anima LATENT 111", [opt("Anima LATENT 111"), opt("MiniMax-H3 LATENT 222")]),
    runninghub_img2vid_workerid: makeEl("SELECT", "视频模板", [opt("视频模板")]),
    runninghub_ref2vid_workerid: makeEl("SELECT", "视频模板", [opt("视频模板")]),
    runninghub_worker: makeEl("TEXTAREA", animaJson),
    runninghub_workflowId: makeEl("INPUT", "111"),
    runninghub_size: makeEl("SELECT", "1024x1024", [opt("1024x1024"), opt("832x1216"), opt("custom")]),
    runninghub_width: makeEl("INPUT", "1024"),
    runninghub_height: makeEl("INPUT", "1024"),
    runninghub_steps: makeEl("INPUT", "20"),
    runninghub_cfg: makeEl("INPUT", "4"),
    runninghub_seed: makeEl("INPUT", "-1"),
    AQT_runninghub: makeEl("SELECT", "best quality", [opt("best quality"), opt("")]),
    UCP_runninghub: makeEl("SELECT", "bad anatomy", [opt(""), opt("bad anatomy")]),
    yusheid_runninghub: makeEl("SELECT", "Anima3D", [opt("默认"), opt("Anima3D"), opt("MiniMax-H3（留空）")]),
    fixedPrompt_runninghub: makeEl("TEXTAREA", "3d, 3d cg"),
    fixedPrompt_end_runninghub: makeEl("TEXTAREA", ""),
    negativePrompt_runninghub: makeEl("TEXTAREA", "photo"),
    runninghub_active_summary: makeEl("DIV"),
    runninghub_gen_hint: makeEl("SPAN"),
    runninghub_quality_badge: makeEl("SPAN")
  };

  const settings3 = {
    runninghub_profile_id: "默认",
    runninghub_profiles: {
      "默认": {},
      "MiniMax-H3 LATENT": {
        runninghub_workerid: "MiniMax-H3 LATENT 222",
        runninghub_worker: h3Json,
        runninghub_workflowId: "222",
        runninghub_width: "960",
        runninghub_height: "1280",
        runninghub_steps: "6",
        runninghub_cfg: "1",
        runninghub_seed: "-1",
        AQT_runninghub: "",
        UCP_runninghub: "",
        yusheid_runninghub: "MiniMax-H3（留空）"
      }
    },
    promptTriggerProfiles: {
      "默认": {
        triggers: [{
          channelActions: [{ source: "profile", channel: "runninghub", profileId: "MiniMax-H3 LATENT" }]
        }]
      }
    },
    runninghub_workers: { "Anima LATENT 111": animaJson, "MiniMax-H3 LATENT 222": h3Json },
    runninghub_workflow_ids: { "Anima LATENT 111": "111", "MiniMax-H3 LATENT 222": "222" },
    runninghub_workerid: "Anima LATENT 111",
    runninghub_worker: animaJson,
    runninghub_workflowId: "111",
    runninghub_size: "1024x1024",
    runninghub_width: "1024",
    runninghub_height: "1024",
    runninghub_steps: "20",
    runninghub_cfg: "4",
    runninghub_seed: "-1",
    AQT_runninghub: "best quality",
    UCP_runninghub: "bad anatomy",
    yusheid_runninghub: "Anima3D",
    yushe: {
      "默认": { fixedPrompt: "", fixedPrompt_end: "", negativePrompt: "" },
      "Anima3D": { fixedPrompt: "3d, 3d cg", fixedPrompt_end: "", negativePrompt: "photo" },
      "MiniMax-H3（留空）": { fixedPrompt: "", fixedPrompt_end: "", negativePrompt: "" }
    }
  };

  const listeners = new Map();
  const modal = {
    find(sel) {
      return {
        on(evt, fn) { listeners.set(`${sel}:${evt}`, fn); }
      };
    }
  };
  let presetUiSynced = 0;
  const toasts = [];
  let nextInput = "";
  const ctx = {
    document: {
      getElementById: id => elements[id] || null,
      createElement: () => makeEl("SPAN")
    },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    $: () => ({ empty() {} }),
    latentCanvasSize,
    getSettings3: () => settings3,
    defaultSettings: { runninghub_profiles: { "默认": {} } },
    syncPresetParamsUI: () => { presetUiSynced++; },
    saveSettingsDebounced67: () => {},
    stylInput: async () => nextInput,
    stylishConfirm: async () => true,
    toastr: { success: m => toasts.push(m), warning: m => toasts.push(m) }
  };
  const api = runInNewContext(
    profileKeysCode + profileHelpersCode + `
      const PROFILE_BACKENDS = {
        runninghub: {
          backendKey: "runninghub",
          label: "RunningHub",
          selectId: "runninghub_profile_id",
          profilesKey: "runninghub_profiles",
          profileIdKey: "runninghub_profile_id",
          btnPrefix: "runninghub_profile",
          autoSaveOnSwitch: true,
          keys: RUNNINGHUB_PROFILE_KEYS,
          defaultProfiles: () => ({ "默认": {} }),
          collect: collectRunninghubProfile,
          apply: applyRunninghubProfile,
          refresh: refreshRunninghubProfileSelect
        },
        comfyui: {
          backendKey: "comfyui",
          label: "ComfyUI",
          selectId: "comfyui_profile_id",
          profilesKey: "comfyui_profiles",
          profileIdKey: "comfyui_profile_id",
          btnPrefix: "comfyui_profile",
          keys: ["workerid"],
          defaultProfiles: () => ({ "默认": {} }),
          collect: () => ({ workerid: "unsaved_edit" }),
          apply: () => {},
          refresh: () => {}
        }
      };
      ({ PROFILE_BACKENDS, bindProfileBackendEvents, refreshRunninghubProfileSelect, syncRunningHubPageState, applyRunninghubProfile });
    `,
    ctx
  );

  api.bindProfileBackendEvents(modal, api.PROFILE_BACKENDS.runninghub);
  api.refreshRunninghubProfileSelect();

  // 1. Switching from initially-empty "默认" to "MiniMax-H3 LATENT" auto-snapshots "默认" first,
  //    and does NOT clobber sibling video select values on partial profiles!
  elements.runninghub_profile_id.value = "MiniMax-H3 LATENT";
  listeners.get("#runninghub_profile_id:change").call(elements.runninghub_profile_id);
  assert.equal(settings3.runninghub_profiles["默认"].runninghub_workflowId, "111");
  assert.equal(settings3.runninghub_profiles["默认"].yusheid_runninghub, "Anima3D");
  assert.equal(settings3.runninghub_workflowId, "222");
  assert.equal(settings3.AQT_runninghub, "");
  assert.equal(settings3.UCP_runninghub, "");
  assert.equal(settings3.yusheid_runninghub, "MiniMax-H3（留空）");
  assert.equal(elements.fixedPrompt_runninghub.value, "");
  assert.equal(elements.runninghub_size.value, "custom");
  assert.equal(elements.runninghub_img2vid_workerid.value, "视频模板");
  assert.ok(elements.runninghub_active_summary.textContent.includes("ID: 222"));
  assert.ok(elements.runninghub_active_summary.textContent.includes("960×1280（云端 1920×2560）"));
  assert.ok(elements.runninghub_gen_hint.textContent.includes("1920×2560"));
  assert.ok(presetUiSynced >= 1);

  // 1b. Sub-4MP H3 warning & actual snapped/clamped decoded output size display.
  settings3.runninghub_width = "512";
  settings3.runninghub_height = "512";
  api.syncRunningHubPageState(settings3);
  assert.ok(elements.runninghub_gen_hint.textContent.includes("低于 4 MP"));
  settings3.runninghub_width = "3000";
  settings3.runninghub_height = "3000";
  api.syncRunningHubPageState(settings3);
  assert.ok(elements.runninghub_active_summary.textContent.includes("2048×2048（云端 4096×4096）"));
  settings3.runninghub_width = "960";
  settings3.runninghub_height = "1280";

  // 2. Rename "MiniMax-H3 LATENT" -> "H3主力" preserves edits, updates profile ID and prompt trigger references.
  elements.runninghub_width.value = "1024";
  elements.runninghub_height.value = "1024";
  nextInput = "H3主力";
  await listeners.get("#runninghub_profile_rename:click").call({});
  assert.equal(settings3.runninghub_profile_id, "H3主力");
  assert.equal(settings3.runninghub_profiles["H3主力"].runninghub_width, "1024");
  assert.equal(settings3.runninghub_profiles["MiniMax-H3 LATENT"], undefined);
  assert.equal(settings3.promptTriggerProfiles["默认"].triggers[0].channelActions[0].profileId, "H3主力");

  // 3. Deleting active "H3主力" falls back to "默认" AND applies "默认" back into settings & DOM!
  elements.runninghub_profile_id.value = "H3主力";
  await listeners.get("#runninghub_profile_delete:click").call({});
  assert.equal(settings3.runninghub_profile_id, "默认");
  assert.equal(settings3.runninghub_workflowId, "111");
  assert.equal(settings3.yusheid_runninghub, "Anima3D");
  assert.equal(elements.fixedPrompt_runninghub.value, "3d, 3d cg");
  assert.equal(elements.runninghub_size.value, "1024x1024");

  // 3b. Missing yusheid_runninghub in a profile falls back cleanly to "默认" instead of leaking old fixed prompt.
  api.applyRunninghubProfile({ yusheid_runninghub: "已删除预设" });
  assert.equal(settings3.yusheid_runninghub, "默认");
  assert.equal(elements.fixedPrompt_runninghub.value, "");

  // 3c. Non-autoSave backends (ComfyUI/NovelAI) do NOT silently overwrite profiles on dropdown switch.
  settings3.comfyui_profile_id = "A";
  settings3.comfyui_profiles = { A: { workerid: "saved_A" }, B: { workerid: "saved_B" } };
  api.bindProfileBackendEvents(modal, api.PROFILE_BACKENDS.comfyui);
  listeners.get("#comfyui_profile_id:change").call({ value: "B" });
  assert.equal(settings3.comfyui_profiles.A.workerid, "saved_A");

  // 4. Generic allIDs loop must ignore RunningHub dedicated fields (including AQT/UCP) so it never double-binds or runs out of order.
  const ignoreLine = section("const ignoreIDs = [", "$(\"#InformationExtracted");
  for (const key of [
    "runninghub_profile_id", "runninghub_workerid", "runninghub_workflowId", "runninghub_size",
    "AQT_runninghub", "UCP_runninghub", "novelai_profile_id", "comfyui_profile_id"
  ]) {
    assert.ok(ignoreLine.includes(`"${key}"`), `ignoreIDs should include ${key}`);
  }
});

test("RunningHub quick LATENT setup isolates H3 vs Anima defaults, restores Anima quality presets after H3, and preserves custom edits on ID update", async () => {
  const animaJson = (await asset("anima-api.json")).toString("utf8");
  const h3Json = (await asset("h3-api.json")).toString("utf8");
  const quickSetupCode =
    section("function findExistingLatentWorkflowId(", "  bindLatentTest();");
  const profileHelpersCode =
    section("var RUNNINGHUB_PROFILE_KEYS = [", "function getSettings3()") +
    section("function ensureProfilesMap(", "function collectNovelaiProfile()") +
    section("function addSelectOptionIfMissing(", "function applyComfyuiProfile(") +
    section("function syncRunningHubSizeSelect(", "function syncSliders()") +
    section("function isPlainObject(", "function sanitizeFilename(");

  const makeEl = (tagName, value = "", options = []) => ({
    tagName,
    value,
    options,
    get selectedIndex() { return this.options.findIndex(o => o.value === this.value); },
    set innerHTML(v) { if (v === "") this.options = []; },
    add(opt) { this.options.push(opt); },
    children: [],
    set textContent(v) { this._text = v === "" ? null : v; if (v === "") this.children = []; },
    get textContent() { return this._text ?? this.children.map(c => c.textContent).join(" | "); },
    appendChild(child) { this.children.push(child); }
  });
  const opt = value => ({ value, text: value, title: value });
  const elements = {
    runninghub_profile_id: makeEl("SELECT", "默认", [opt("默认")]),
    runninghub_workerid: makeEl("SELECT", "旧预设", [opt("旧预设")]),
    runninghub_worker: makeEl("TEXTAREA", "{}"),
    runninghub_workflowId: makeEl("INPUT", "999"),
    runninghub_size: makeEl("SELECT", "1024x1024", [opt("1024x1024"), opt("832x1216"), opt("custom")]),
    runninghub_width: makeEl("INPUT", "1024"),
    runninghub_height: makeEl("INPUT", "1024"),
    runninghub_steps: makeEl("INPUT", "20"),
    runninghub_cfg: makeEl("INPUT", "7"),
    runninghub_seed: makeEl("INPUT", "-1"),
    AQT_runninghub: makeEl("SELECT", "best quality", [opt("best quality"), opt("")]),
    UCP_runninghub: makeEl("SELECT", "bad anatomy", [opt(""), opt("bad anatomy")]),
    yusheid_runninghub: makeEl("SELECT", "默认", [opt("默认")]),
    fixedPrompt_runninghub: makeEl("TEXTAREA", ""),
    fixedPrompt_end_runninghub: makeEl("TEXTAREA", ""),
    negativePrompt_runninghub: makeEl("TEXTAREA", ""),
    runninghub_active_summary: makeEl("DIV"),
    runninghub_gen_hint: makeEl("SPAN"),
    runninghub_quality_badge: makeEl("SPAN")
  };
  const settings3 = {
    runninghub_profile_id: "默认",
    runninghub_profiles: { "默认": {} },
    runninghub_workers: { "旧预设": "{}" },
    runninghub_workflow_ids: { "旧预设": "999" },
    runninghub_workerid: "旧预设",
    runninghub_worker: "{}",
    runninghub_workflowId: "999",
    runninghub_size: "1024x1024",
    runninghub_width: "1024",
    runninghub_height: "1024",
    runninghub_steps: "20",
    runninghub_cfg: "7",
    runninghub_seed: "-1",
    AQT_runninghub: "best quality",
    UCP_runninghub: "bad anatomy",
    yusheid_runninghub: "默认",
    yushe: { "默认": { fixedPrompt: "3d, 3d cg", fixedPrompt_end: "", negativePrompt: "" } }
  };
  const defaultSettings = {
    runninghub_profiles: { "默认": {} },
    AQT_runninghub: "best quality",
    UCP_runninghub: "bad anatomy"
  };

  const api = runInNewContext(
    profileHelpersCode + `
      const PROFILE_BACKENDS = {
        runninghub: {
          backendKey: "runninghub",
          label: "RunningHub",
          selectId: "runninghub_profile_id",
          profilesKey: "runninghub_profiles",
          profileIdKey: "runninghub_profile_id",
          btnPrefix: "runninghub_profile",
          autoSaveOnSwitch: true,
          keys: RUNNINGHUB_PROFILE_KEYS,
          defaultProfiles: () => ({ "默认": {} }),
          collect: collectRunninghubProfile,
          apply: applyRunninghubProfile,
          refresh: refreshRunninghubProfileSelect
        }
      };
      const importMetaUrl = "file:///fake/st-chatu8/index.js";
      function refreshAllWorkerSelects() {
        const wEl = document.getElementById("runninghub_workerid");
        const tEl = document.getElementById("runninghub_worker");
        const idEl = document.getElementById("runninghub_workflowId");
        const name = settings3.runninghub_workerid;
        if (wEl && name) {
          addSelectOptionIfMissing("runninghub_workerid", name);
          wEl.value = name;
        }
        if (tEl && name) tEl.value = settings3.runninghub_workers[name] || "";
        if (idEl && name) idEl.value = settings3.runninghub_workflow_ids[name] || "";
        syncRunningHubPageState(settings3);
      }
      function refreshPromptPresetSelectors() {}
      function saveSettingsDebounced57() {}
      ${quickSetupCode.replaceAll("import.meta.url", "importMetaUrl")}
      ({ findExistingLatentWorkflowId, applyQuickLatentModelSetup });
    `,
    {
      URL,
      settings3,
      defaultSettings,
      document: {
        getElementById: id => elements[id] || null,
        createElement: () => makeEl("SPAN")
      },
      Option: class { constructor(text, value) { this.text = text; this.value = value; } },
      $: () => ({ empty() {} }),
      latentCanvasSize,
      getSettings3: () => settings3,
      syncPresetParamsUI: () => {},
      fetch: async url => new Response(url.endsWith("h3-api.json") ? h3Json : animaJson)
    }
  );

  // 1. Configure MiniMax-H3 first -> auto-snapshots "默认", clears quality presets, isolates prompt preset.
  const r1 = await api.applyQuickLatentModelSetup({
    profileName: "MiniMax-H3 LATENT",
    workerPrefix: "MiniMax-H3 LATENT",
    templateFile: "h3-api.json",
    id: "222",
    steps: 6,
    cfg: 1,
    qualityDefaults: { aqt: "", ucp: "" },
    preferredPromptPreset: "MiniMax-H3（留空）"
  });
  assert.equal(r1.updatedExisting, false);
  assert.equal(settings3.runninghub_profiles["默认"].runninghub_workflowId, "999");
  assert.equal(settings3.runninghub_profile_id, "MiniMax-H3 LATENT");
  assert.equal(settings3.AQT_runninghub, "");
  assert.equal(settings3.UCP_runninghub, "");
  assert.equal(settings3.yusheid_runninghub, "MiniMax-H3（留空）");

  // 2. Immediately configure Anima second -> restores Anima default quality presets and switches away from H3 empty prompt!
  const r2 = await api.applyQuickLatentModelSetup({
    profileName: "Anima LATENT",
    workerPrefix: "Anima LATENT",
    templateFile: "anima-api.json",
    id: "111",
    steps: 20,
    cfg: 4,
    qualityDefaults: { aqt: defaultSettings.AQT_runninghub, ucp: defaultSettings.UCP_runninghub }
  });
  assert.equal(r2.updatedExisting, false);
  assert.equal(settings3.runninghub_profile_id, "Anima LATENT");
  assert.equal(settings3.AQT_runninghub, "best quality");
  assert.equal(settings3.UCP_runninghub, "bad anatomy");
  assert.equal(settings3.yusheid_runninghub, "默认");

  // 3. Customize Anima LATENT size to 832x1216, switch to H3, then update Anima ID to 333 -> keeps 832x1216!
  elements.runninghub_width.value = "832";
  elements.runninghub_height.value = "1216";
  settings3.runninghub_width = "832";
  settings3.runninghub_height = "1216";
  settings3.runninghub_profiles["Anima LATENT"].runninghub_width = "832";
  settings3.runninghub_profiles["Anima LATENT"].runninghub_height = "1216";
  settings3.runninghub_profile_id = "MiniMax-H3 LATENT";
  assert.equal(api.findExistingLatentWorkflowId("Anima LATENT", "Anima LATENT"), "111");
  const r3 = await api.applyQuickLatentModelSetup({
    profileName: "Anima LATENT",
    workerPrefix: "Anima LATENT",
    templateFile: "anima-api.json",
    id: "333",
    steps: 20,
    cfg: 4,
    qualityDefaults: { aqt: defaultSettings.AQT_runninghub, ucp: defaultSettings.UCP_runninghub }
  });
  assert.equal(r3.updatedExisting, true);
  assert.equal(settings3.runninghub_workflowId, "333");
  assert.equal(settings3.runninghub_width, "832");
  assert.equal(settings3.runninghub_height, "1216");
  assert.equal(settings3.AQT_runninghub, "best quality");
  assert.equal(api.findExistingLatentWorkflowId("Anima LATENT", "Anima LATENT"), "333");
});
