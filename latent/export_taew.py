"""Build the bundled TAEW2.1 (MIT) and mobile student ONNX decoders.

Developer tool only. The extension runs the exported model without Python.
sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29, AFPL v9.
"""
import argparse
import hashlib
from pathlib import Path

import numpy as np
from onnx import TensorProto, checker, helper, numpy_helper, save
from safetensors.numpy import load_file

SOURCE_SHA256 = "04766eac0221b5390b985ae3fdcca652cbb4b1e8b82b28ea7ff89dfad1b1a93f"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("source", type=Path)
parser.add_argument("--mobile", action="store_true", help="export the single-image student weights")
options = parser.parse_args()
source = options.source
if not options.mobile and hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA256:
    raise ValueError("Expected the original taew2_1.safetensors")
weights = load_file(source)
nodes, constants = [], []


def op(kind, *args, **attrs):
    name = f"{kind}_{len(nodes)}"
    nodes.append(helper.make_node(kind, list(args), [name], **attrs))
    return name


def const(value, dtype=np.float32):
    name = f"const_{len(constants)}"
    constants.append(numpy_helper.from_array(np.asarray(value, dtype=dtype), name))
    return name


def conv(x, layer, *, current_only=False, last_only=False):
    name = str(layer) if options.mobile else f"decoder.{layer}"
    kernel = weights[name + ".weight"]
    if current_only:
        # With no earlier frame, the memory half of the input is zero.
        kernel = kernel[:, :kernel.shape[1] // 2]
    if last_only:
        kernel = kernel[kernel.shape[0] // 2:]
    pad = kernel.shape[-1] // 2
    args = [x, op("Cast", const(kernel, np.float16), to=TensorProto.FLOAT)]
    if name + ".bias" in weights:
        args.append(const(weights[name + ".bias"]))
    return op("Conv", *args, pads=[pad] * 4)


def block(x, layer, temporal):
    signal = x
    if temporal:
        # The last three memory blocks operate on two consecutive frames.
        first = op("Gather", x, const([0], np.int64), axis=0)
        memory = op("Concat", op("Mul", first, const(0)), first, axis=0)
        signal = op("Concat", x, memory, axis=1)
    y = op("Relu", conv(signal, f"{layer}.conv.0", current_only=not temporal))
    y = op("Relu", conv(y, f"{layer}.conv.2"))
    return op("Relu", op("Add", x, conv(y, f"{layer}.conv.4")))


# ComfyUI SaveLatent retains raw VAE latents. TAEW expects the Wan 2.1
# diffusion coordinates, with the Qwen Image VAE channel statistics.
mean = [-.7571, -.7089, -.9113, .1075, -.1745, .9653, -.1517, 1.5508,
        .4134, -.0715, .5517, -.3632, -.1922, -.9497, .2503, -.2921]
std = [2.8184, 1.4541, 2.3275, 2.6558, 1.2196, 1.7708, 2.6052, 2.0743,
       3.2687, 2.1526, 2.8652, 1.5579, 1.6382, 1.1253, 2.8251, 1.916]
x = op("Sub", "latent", const(np.reshape(mean, (1, 16, 1, 1))))
x = op("Div", x, const(np.reshape(std, (1, 16, 1, 1))))
x = op("Mul", op("Tanh", op("Div", x, const(3))), const(3))
if options.mobile:
    # Conv + residual SiLU blocks, with three 2x subpixel upsampling stages.
    x = conv(x, 0)
    for step in (1, 2, 5, 8):
        branch = conv(x, f"{step}.branch.0")
        branch = op("Mul", branch, op("Sigmoid", branch))
        x = op("Add", x, conv(branch, f"{step}.branch.2"))
        if step != 1:
            x = op("DepthToSpace", conv(x, step + 1), blocksize=2, mode="CRD")
    x = op("Add", x, const(.5))
else:
    x = op("Relu", conv(x, 1))
    for start in (3, 9, 15):
        for i in range(start, start + 3):
            x = block(x, i, temporal=start == 15)
        # Pointwise TGrow commutes with nearest-neighbour upsampling. After the
        # last memory block only the final frame contributes to the output.
        if start == 15:
            x = op("Gather", x, const([1], np.int64), axis=0)
        x = conv(x, f"{start + 4}.conv", last_only=start == 15)
        if start == 9:
            x = op("Reshape", x, const([2, 128, 0, 0], np.int64))
        x = op("Resize", x, "", const([1, 1, 2, 2]), mode="nearest",
               coordinate_transformation_mode="asymmetric", nearest_mode="floor")
        x = conv(x, start + 5)
    x = conv(op("Relu", x), 22)
nodes.append(helper.make_node("Clip", [x, const(0), const(1)], ["rgb"]))
graph = helper.make_graph(nodes, "anima-mobile" if options.mobile else "taew2_1_still",
    [helper.make_tensor_value_info("latent", TensorProto.FLOAT, [1, 16, "h", "w"])],
    [helper.make_tensor_value_info("rgb", TensorProto.FLOAT, [1, 3, "out_h", "out_w"])],
    initializer=constants)
model = helper.make_model(graph, ir_version=9, opset_imports=[helper.make_opsetid("", 17)])
checker.check_model(model)
save(model, Path(__file__).with_name("anima-mobile.onnx" if options.mobile else "taew2_1.onnx"))
