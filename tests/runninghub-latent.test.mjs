// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// RunningHub LATENT regression tests. Aladdin Free Public License v9.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkLatentDecoder, chooseOutput, isLatent, latentNodeIds, parseLatent } from "../runninghub-latent.js";
import { renderLatent } from "../latent/decoder.js";

const asset = name => readFile(new URL("../latent/" + name, import.meta.url));

function fixture(dtype = "F32", shape = [1, 16, 1, 4, 5]) {
  const data = dtype === "F32" ? new Float32Array(320) : new Uint16Array(320);
  data[0] = { F32: -1.5, F16: 0xbe00, BF16: 0xbfc0 }[dtype];
  const json = JSON.stringify({
    __metadata__: { prompt: "test", workflow: "{}" },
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
