// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// Tiled Anima decoding and per-tile pacing. Aladdin Free Public License v9.
import * as ort from "./vendor/ort.js";

// WebViews do not generally provide cross-origin isolation or SharedArrayBuffer.
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

const tile = 32;
const scale = 8;

function runTile(session, { samples, width, height }, left, top, right, bottom) {
  const w = right - left;
  const h = bottom - top;
  const input = new Float32Array(16 * w * h);
  for (let c = 0; c < 16; c++) {
    for (let row = 0; row < h; row++) {
      const start = (c * height + top + row) * width + left;
      input.set(samples.subarray(start, start + w), (c * h + row) * w);
    }
  }
  return session.run({ latent: new ort.Tensor("float32", input, [1, 16, h, w]) });
}

export async function renderLatent(data, progress, signal) {
  const { width, height } = data;
  const halo = data.eco ? 5 : 8;
  ort.env.wasm.wasmBinary = data.wasm;
  const session = await ort.InferenceSession.create(data.model, {
    executionProviders: ["wasm"], enableMemPattern: false
  });
  try {
    const pixels = new Uint8ClampedArray(width * height * scale * scale * 4);
    const count = Math.ceil(width / tile) * Math.ceil(height / tile);
    let done = 0;
    for (let y = 0; y < height; y += tile) {
      for (let x = 0; x < width; x += tile) {
        if (signal?.aborted) throw signal.reason;
        const start = performance.now();
        const left = Math.max(0, x - halo), top = Math.max(0, y - halo);
        const right = Math.min(width, x + tile + halo), bottom = Math.min(height, y + tile + halo);
        const { rgb } = await runTile(session, data, left, top, right, bottom);
        // Crop the overlap and convert the planar RGB output to ImageData.
        const plane = rgb.dims[2] * rgb.dims[3];
        const values = rgb.data;
        for (let row = 0; row < Math.min(height - y, tile) * scale; row++) {
          let src = ((y - top) * scale + row) * rgb.dims[3] + (x - left) * scale;
          let dest = ((y * scale + row) * width + x) * scale * 4;
          for (let col = 0; col < Math.min(width - x, tile) * scale; col++, src++) {
            pixels[dest++] = values[src] * 255;
            pixels[dest++] = values[src + plane] * 255;
            pixels[dest++] = values[src + 2 * plane] * 255;
            pixels[dest++] = 255;
          }
        }
        rgb.dispose();
        progress(++done, count);
        // Pace the worker itself so the next tile never needs a foreground UI callback.
        if (done < count && (data.eco || typeof document !== "undefined")) {
          const rest = data.eco ? Math.min(1000, performance.now() - start) : 0;
          await new Promise(resolve => setTimeout(resolve, rest));
        }
      }
    }
    return pixels;
  } finally {
    await session.release();
  }
}
