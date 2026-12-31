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
