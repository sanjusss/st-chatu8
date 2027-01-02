"""Build the bundled low-power Anima (16ch) and MiniMax-H3 (24ch) ONNX decoders.

Developer tool only. The extension runs the exported models without Python.
sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-31, AFPL v9.
"""
import argparse
from pathlib import Path

import numpy as np
from onnx import TensorProto, checker, helper, numpy_helper, save
from safetensors.numpy import load_file

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("source", type=Path, help="safetensors weights from distill_mobile.py or distill_h3_mobile.py")
parser.add_argument("--target", choices=("anima", "h3"), default="anima",
                    help="anima: 16ch 8x (Qwen Image VAE stats); h3: 24ch 8x (normalized H3 latents)")
options = parser.parse_args()
weights = load_file(options.source)
nodes, constants = [], []


def op(kind, *args, **attrs):
    name = f"{kind}_{len(nodes)}"
    nodes.append(helper.make_node(kind, list(args), [name], **attrs))
    return name


def const(value, dtype=np.float32):
    name = f"const_{len(constants)}"
    constants.append(numpy_helper.from_array(np.asarray(value, dtype=dtype), name))
    return name


def conv(x, layer):
    name = str(layer)
    kernel = weights[name + ".weight"]
    pad = kernel.shape[-1] // 2
    args = [x, op("Cast", const(kernel, np.float16), to=TensorProto.FLOAT)]
    if name + ".bias" in weights:
        args.append(const(weights[name + ".bias"]))
    return op("Conv", *args, pads=[pad] * 4)


if options.target == "anima":
    channels = 16
    # ComfyUI SaveLatent retains raw VAE latents for Anima. Normalize with Qwen Image VAE stats.
    mean = [-.7571, -.7089, -.9113, .1075, -.1745, .9653, -.1517, 1.5508,
            .4134, -.0715, .5517, -.3632, -.1922, -.9497, .2503, -.2921]
    std = [2.8184, 1.4541, 2.3275, 2.6558, 1.2196, 1.7708, 2.6052, 2.0743,
           3.2687, 2.1526, 2.8652, 1.5579, 1.6382, 1.1253, 2.8251, 1.916]
    x = op("Sub", "latent", const(np.reshape(mean, (1, 16, 1, 1))))
    x = op("Div", x, const(np.reshape(std, (1, 16, 1, 1))))
    out_name, graph_name = "anima-mobile.onnx", "anima-mobile"
else:
    channels = 24
    # ComfyUI SaveLatent for MiniMax-H3 already stores normalized ~Gaussian latents (latent_format=None for TAEH3).
    x = "latent"
    out_name, graph_name = "h3-mobile.onnx", "h3-mobile"

in_channels = weights["0.weight"].shape[1]
if in_channels != channels:
    raise ValueError(f"Expected {channels} input channels for --target {options.target}, got {in_channels}")

x = op("Mul", op("Tanh", op("Div", x, const(3))), const(3))
# Conv + residual SiLU blocks, with three 2x subpixel upsampling stages (8x total).
x = conv(x, 0)
for step in (1, 2, 5, 8):
    branch = conv(x, f"{step}.branch.0")
    branch = op("Mul", branch, op("Sigmoid", branch))
    x = op("Add", x, conv(branch, f"{step}.branch.2"))
    if step != 1:
        x = op("DepthToSpace", conv(x, step + 1), blocksize=2, mode="CRD")
x = op("Add", x, const(.5))
nodes.append(helper.make_node("Clip", [x, const(0), const(1)], ["rgb"]))
graph = helper.make_graph(
    nodes, graph_name,
    [helper.make_tensor_value_info("latent", TensorProto.FLOAT, [1, channels, "h", "w"])],
    [helper.make_tensor_value_info("rgb", TensorProto.FLOAT, [1, 3, "out_h", "out_w"])],
    initializer=constants,
)
model = helper.make_model(graph, ir_version=9, opset_imports=[helper.make_opsetid("", 17)])
checker.check_model(model)
out_path = Path(__file__).with_name(out_name)
save(model, out_path)
print(f"Saved {out_path} ({out_path.stat().st_size} bytes)")
