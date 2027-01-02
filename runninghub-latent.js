// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-31
// RunningHub Anima & MiniMax-H3 LATENT output, mobile decoding and redraw checks. Aladdin Free Public License v9.

const maxSize = 16 * 1024 * 1024;
const burstGap = 2000;
const latentSpecs = {
  16: { label: "Anima", model: "anima-mobile.onnx" },
  24: { label: "MiniMax-H3", model: "h3-mobile.onnx" }
};
let nextStart = 0;
let lastSeed;
let lastInput;

// Keep auto seeds within the range of signed 32-bit workflow inputs. Some
// extensions replace Math.random, so prefer the WebView's own random source.
export function nextLatentSeed() {
  const source = globalThis.crypto;
  const value = source?.getRandomValues
    ? source.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff
    : Math.floor(Math.random() * 0x80000000);
  lastSeed = value === lastSeed ? (value + 1) % 0x80000000 : value;
  return lastSeed;
}

// A raw API export may contain the canvas example's literal seed, which a
// template diff otherwise omits. Never replace links to upstream seed nodes.
export function bindLatentSeed(workflow, ids, overrides, seed) {
  if (ids.length !== 1) return;
  const link = workflow[ids[0]]?.inputs?.samples;
  if (!Array.isArray(link)) return;
  const nodeId = String(link[0]);
  const sampler = workflow[nodeId];
  const value = sampler?.inputs?.seed;
  if (sampler?.class_type !== "KSampler" || Array.isArray(value) || !/^(?:-1|\d+)$/.test(String(value))) return;
  const entry = overrides.find(item => item.nodeId === nodeId && item.fieldName === "seed");
  if (entry) return entry;
  const override = { nodeId, fieldName: "seed", fieldValue: seed };
  overrides.push(override);
  return override;
}

// Only the API prompt can describe this run. The UI workflow may still carry
// an example seed. Do not retain prompt text or pass it to the decoder worker.
function recordedSeed(prompt, nodeId) {
  if (!nodeId || typeof prompt !== "string") return;
  try {
    const sampler = JSON.parse(prompt)?.[nodeId];
    const value = sampler?.inputs?.seed;
    if (sampler?.class_type !== "KSampler") return;
    if (Number.isSafeInteger(value) && value >= 0) return String(value);
    if (typeof value === "string" && /^\d{1,20}$/.test(value)) return value;
  } catch {
    // The optional prompt may be omitted, redacted, or in another format.
  }
}

async function inputFingerprint({ width, height, channels, samples }) {
  // Compare tensor bytes only. Timestamps and prompts can change between jobs.
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", samples);
    const hex = Array.from(new Uint8Array(digest, 0, 8), n => n.toString(16).padStart(2, "0")).join("");
    return `${channels}ch-${width}x${height}-${hex}`;
  } catch {
    // Diagnostics are optional on WebViews without Web Crypto.
    return null;
  }
}

export function latentNodeIds(workflow) {
  return Object.keys(workflow || {}).filter(id => workflow[id]?.class_type === "SaveLatent" && !workflow[id].mode);
}

// MiniMax-H3-Image uses 16x spatial downsampling while our mobile decoder
// renders 8x directly, so a SaveLatent H3 workflow samples at 2x canvas
// (e.g. 1024x1024 requested -> 2048x2048 4MP cloud canvas -> 1024x1024 output),
// snapped to multiples of 32 as required by MiniMaxH3ImageConditioning.
export function latentCanvasSize(workflow, width, height) {
  const parseDim = v => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 1024;
  };
  const reqW = parseDim(width);
  const reqH = parseDim(height);
  const hasH3 = Object.values(workflow || {}).some(
    node => node?.class_type === "MiniMaxH3ImageConditioning" && !node.mode
  );
  if (!hasH3 || !latentNodeIds(workflow).length) return { width: reqW, height: reqH, scaled: false };
  const snap = n => Math.min(4096, Math.max(32, Math.round((n * 2) / 32) * 32));
  return { width: snap(reqW), height: snap(reqH), scaled: true };
}

function declaresLatent(item) {
  return /^\.?latents?$/i.test(item?.outputType || item?.fileType || "") ||
    /\.latent$/i.test((item?.url || "").split(/[?#]/, 1)[0]);
}

export function chooseOutput(results, ids) {
  if (!ids.length) return results[0];
  return results.find(item => ids.includes(String(item.nodeId))) ||
    results.find(declaresLatent) || results[0];
}

// Signed URLs may lack an extension. Both ZIP and LATENT can be octet-stream.
function readHeader(buffer) {
  if (buffer.byteLength < 10) return;
  const view = new DataView(buffer);
  const size = view.getUint32(0, true);
  if (view.getUint32(4, true) || size > 2 * 1024 * 1024 || size + 8 > buffer.byteLength || view.getUint8(8) !== 123) return;
  try {
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)));
    if (header?.latent_tensor) return { tensor: header.latent_tensor, offset: 8 + size, prompt: header.__metadata__?.prompt };
  } catch {
    return;
  }
}

export function isLatent(item, buffer) {
  return declaresLatent(item) || Boolean(readHeader(buffer));
}

export function parseLatent(buffer, seedNodeId) {
  const header = readHeader(buffer);
  if (!header || buffer.byteLength > maxSize) throw new Error("需要有效的 ComfyUI .latent 文件（最大 16 MiB）");
  const { shape, dtype, data_offsets: range } = header.tensor;
  const spec = Array.isArray(shape) && Number.isInteger(shape[1]) && Object.hasOwn(latentSpecs, shape[1])
    ? latentSpecs[shape[1]] : null;
  if (!Array.isArray(shape) || shape[0] !== 1 || !spec ||
      !(shape.length === 4 || (shape.length === 5 && shape[2] === 1))) {
    throw new Error("仅支持 Anima（16 通道）或 MiniMax-H3（24 通道）的单张 LATENT，不支持视频或多图批次");
  }
  const channels = shape[1];
  const [height, width] = shape.slice(-2);
  if (![height, width].every(n => Number.isInteger(n) && n > 0 && n <= 256)) {
    throw new Error("LATENT 尺寸超限，输出每边最多 2048 像素");
  }
  const length = channels * width * height;
  const bytes = dtype === "F32" ? 4 : 2;
  if (!["F32", "F16", "BF16"].includes(dtype) || !Array.isArray(range) || range.length !== 2 ||
      !range.every(Number.isSafeInteger) || range[0] < 0 || range[1] - range[0] !== length * bytes ||
      header.offset + range[1] > buffer.byteLength) {
    throw new Error("LATENT 数据类型不支持或文件不完整");
  }
  const src = new DataView(buffer, header.offset + range[0], length * bytes);
  const samples = new Float32Array(length);
  const bits = new Uint32Array(samples.buffer);
  for (let i = 0; i < length; ++i) {
    if (dtype === "F32") {
      samples[i] = src.getFloat32(i * 4, true);
    } else {
      const v = src.getUint16(i * 2, true);
      if (dtype === "BF16") {
        bits[i] = v << 16;
      } else {
        const exponent = (v >> 10) & 31;
        const fraction = v & 1023;
        if (exponent === 31) throw new Error("LATENT 中含非有限数值");
        samples[i] = (v & 32768 ? -1 : 1) * (exponent ? (1024 + fraction) * 2 ** (exponent - 25) : fraction * 2 ** -24);
      }
    }
    if (!Number.isFinite(samples[i])) throw new Error("LATENT 中含非有限数值");
  }
  return {
    width, height, channels, label: spec.label, modelName: spec.model,
    samples, seed: recordedSeed(header.prompt, seedNodeId)
  };
}

export function checkLatentDecoder() {
  // A minimal v128.const module tests WASM SIMD without loading any model assets.
  const simd = [0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,22,1,20,0,253,12,...Array(16).fill(0),11];
  if (!globalThis.WebAssembly?.validate(new Uint8Array(simd))) {
    throw new Error("LATENT 本地解码需要 WebAssembly SIMD，请更新系统 WebView");
  }
}

async function asset(name, signal) {
  const response = await fetch(new URL("./latent/" + name, import.meta.url).href, { signal });
  if (!response.ok) throw new Error(`解码资源 ${name} 加载失败 (HTTP ${response.status})，请重新安装插件`);
  return response.arrayBuffer();
}

// Some WebViews support ES modules on the page but disallow module workers
// on custom schemes. Only fall back before transferring the input buffers.
async function render(data, progress, signal) {
  const onPage = async () => {
    const { renderLatent } = await import("./latent/decoder.js");
    return renderLatent(data, progress, signal);
  };
  let worker;
  try {
    worker = new Worker(new URL("./latent/worker.js", import.meta.url), { type: "module" });
  } catch {
    return onPage();
  }
  let started = false;
  let timer, abort;
  try {
    const pixels = await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => resolve(null), 10000);
      worker.onerror = event => {
        event.preventDefault();
        if (!started) resolve(null);
        else reject(new Error(event.message || "解码线程意外退出"));
      };
      worker.onmessage = ({ data: message }) => {
        if (message.ready) {
          clearTimeout(timer);
          started = true;
          try {
            worker.postMessage(data, [data.samples.buffer, data.wasm, data.model]);
          } catch (error) {
            reject(error);
          }
        } else if (message.error) reject(new Error(message.error));
        else if (message.pixels) resolve(message.pixels);
        else progress(message.done, message.count);
      };
    });
    if (pixels) return pixels;
  } finally {
    worker.terminate();
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
  return onPage();
}

async function decode(buffer, signal, progress, { jpeg, seedNodeId, onInput }) {
  if (signal?.aborted) throw signal.reason;
  checkLatentDecoder();
  const data = parseLatent(buffer, seedNodeId);
  // Give the device a short break before another low-power job, even in the background.
  const gap = nextStart - performance.now();
  if (gap > 0) await new Promise(resolve => setTimeout(resolve, gap));
  if (signal?.aborted) throw signal.reason;
  [data.wasm, data.model] = await Promise.all([
    asset("vendor/ort-wasm-simd-threaded.wasm", signal),
    asset(data.modelName, signal)
  ]);
  // The worker takes ownership of the buffer, so hash it before rendering.
  const fingerprint = onInput && await inputFingerprint(data);
  if (signal?.aborted) throw signal.reason;
  const pixels = await render(data, (done, count) => progress(done, count, data.label), signal);
  nextStart = performance.now() + burstGap;
  if (signal?.aborted) throw signal.reason;
  const canvas = document.createElement("canvas");
  canvas.width = data.width * 8;
  canvas.height = data.height * 8;
  try {
    canvas.getContext("2d").putImageData(new ImageData(pixels, canvas.width, canvas.height), 0, 0);
    // Encode directly from pixels, avoiding a PNG encode/decode round trip for JPEG storage.
    const image = await new Promise(resolve => canvas.toBlob(resolve, jpeg ? "image/jpeg" : "image/png", 0.98));
    if (!image) throw new Error("无法导出解码图片");
    if (onInput && !signal?.aborted) {
      onInput(fingerprint, !!fingerprint && fingerprint === lastInput, data.seed, data.label);
      lastInput = fingerprint;
    }
    return image;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Serialize inference so concurrent RunningHub jobs share the same memory budget.
let queue = Promise.resolve();
export function decodeLatent(buffer, signal, progress = () => {}, options = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const result = queue.then(() => decode(buffer, signal, progress, options));
  queue = result.then(() => {}, () => {});
  if (!signal) return result;
  // A queued task can be cancelled while the previous file is still rendering.
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function bindLatentTest() {
  const input = document.getElementById("runninghub_latent_file");
  const status = document.getElementById("runninghub_latent_status");
  const preview = document.getElementById("runninghub_latent_preview");
  const clear = document.getElementById("runninghub_latent_clear");
  if (!input || !status || !preview || !clear) return;
  let controller;
  clear.onclick = () => {
    controller?.abort();
    preview.hidden = true;
    preview.removeAttribute("src");
    status.textContent = "";
    clear.style.display = "none";
  };
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    const start = performance.now();
    input.disabled = true;
    controller = new AbortController();
    const { signal } = controller;
    clear.style.display = "";
    clear.textContent = "取消测试";
    preview.hidden = true;
    preview.removeAttribute("src");
    status.textContent = "省电模式 · 等待解码…";
    let decodedLabel = "LATENT";
    try {
      if (file.size > maxSize) throw new Error("文件超过 16 MiB");
      const png = await decodeLatent(await file.arrayBuffer(), signal, (done, count, label) => {
        if (label) decodedLabel = label;
        status.textContent = `${decodedLabel} · 省电解码… ${done} / ${count}`;
      });
      const url = URL.createObjectURL(png);
      try {
        preview.src = url;
        await preview.decode();
        if (signal.aborted) return;
        preview.hidden = false;
        clear.textContent = "清除预览";
        const elapsed = ((performance.now() - start) / 1000).toFixed(1);
        status.textContent = `解码成功 · ${decodedLabel} · ${preview.naturalWidth} × ${preview.naturalHeight} · ${elapsed} 秒`;
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
      clear.style.display = "none";
    } finally {
      controller = null;
      input.disabled = false;
      input.value = "";
    }
  };
}
