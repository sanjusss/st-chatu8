"""Developer-only recipe for the bundled low-power MiniMax-H3-Image 8x decoder.

Distils the single-frame output of madebyollin/taehv's taeh3 (MIT), downsampled
2x (16x -> 8x), from procedural tensors. A 2048x2048 (4 MP) H3 latent has shape
[1, 24, 1, 128, 128], so 8x mobile decoding outputs 1024x1024 directly.
sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-31, AFPL v9.
"""
from copy import deepcopy
import hashlib
import importlib.util
import math
from pathlib import Path
import random
import sys

from safetensors.torch import save_file
import torch
from torch import nn
import torch.nn.functional as F


def load_teacher(folder):
    code, weights = folder / "taehv.py", folder / "taeh3.safetensors"
    if hashlib.sha256(code.read_bytes()).hexdigest() != "99545f093b36c16297ad182ce18a5dce2ebc98bb611f5e8dfa2dce431ba39ce2":
        raise ValueError("Unexpected taehv.py revision")
    if hashlib.sha256(weights.read_bytes()).hexdigest() != "4fd022bfcab08772fe0536b17ea1a3bbb5625be11e397868d1c5d891863d4c13":
        raise ValueError("Unexpected TAEH3 checkpoint")
    spec = importlib.util.spec_from_file_location("taehv", code)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module, module.TAEHV(str(weights), arch_name="taeh3").eval()


def noise(batch, n, channels, k):
    grid = torch.randn(batch, channels, k, k)
    return F.interpolate(grid, (n, n), mode="bilinear", align_corners=False)


def fields(batch, n):
    shape = (batch, 24, 1, 1)
    z = .35 * torch.randn(shape) + (
        noise(batch, n, 24, 3) * .9 + noise(batch, n, 24, 7) * .8
        + noise(batch, n, 24, n) * torch.rand(shape) * .85
    )
    edge = noise(batch, n, 1, 4).sign()
    z += edge * torch.randn(shape) * torch.rand(shape) * .55
    return z * (torch.rand(shape) * .85 + .5)


def patterns(batch, n):
    edge = noise(batch, n, 1, 4) + .16 * noise(batch, n, 1, 14)
    x = noise(batch, n, 3, 2) + .4 * noise(batch, n, 3, 5) + .2 * noise(batch, n, 3, 19)
    x += torch.randn(batch, 3, 1, 1) * (edge * 36).tanh()
    x -= 2 * torch.exp(-((edge * 22) ** 2))
    x += torch.rand(batch, 1, 1, 1) * .24 * torch.randn(batch, 1, n, n)
    x += .18 * (noise(batch, n, 1, 3) * 80).sin()
    return (x * torch.rand(batch, 1, 1, 1) * 1.7 + torch.randn(batch, 3, 1, 1) * .3).sigmoid()


def shapes(batch, n):
    coord = torch.linspace(-1., 1., n)
    y, x = torch.meshgrid(coord, coord, indexing="ij")
    surface = patterns(batch, n)
    for _ in range(18):
        x0, y0, tilt, rx, ry = torch.rand(5, batch, 1, 1, 1)
        u, v = x - 2 * x0 + 1, y - 2 * y0 + 1
        r = ((u + v * (tilt - .5)) / (rx * .42 + .015)) ** 2 + (v / (ry * .34 + .01)) ** 2
        ink = torch.rand(batch, 3, 1, 1)
        surface = torch.where(r < 1, ink * (.9 + .3 * v - .16 * u), surface)
        outline = torch.rand(batch, 1, 1, 1) * .18
        surface = torch.where((r - 1).abs() < outline, ink * .25, surface)
    return surface.clamp_(0, 1)


@torch.no_grad()
def teacher_decode_still(mod, teacher, z):
    # Exact causal single-frame decode matching ComfyUI TAEHV.decode(single_frame=True).
    raw = mod.apply_model_with_memblocks(teacher.decoder, z, True, False)
    return teacher.postprocess_output_frames(raw[:, teacher.frames_to_trim:])[:, 0]


@torch.no_grad()
def teacher_decode_8x(mod, teacher, z):
    return F.avg_pool2d(teacher_decode_still(mod, teacher, z), 2)


@torch.no_grad()
def teacher_encode_still(mod, teacher, frames):
    # Exact causal single-frame encode: token 0 depends only on [0, 0, 0, frame].
    x4 = F.pad(frames, (0, 0, 0, 0, 0, 0, 3, 0))
    x4 = teacher.preprocess_input_frames(x4)
    return mod.apply_model_with_memblocks(teacher.encoder, x4, True, False)


@torch.no_grad()
def make_pairs(folder, refine=False, count=None):
    torch.manual_seed(2829 if refine else 42029)
    mod, teacher = load_teacher(folder)
    pairs = []
    total = count or (64 if refine else 96)
    for i in range(total):
        if refine:
            # 24x24 latent -> 384x384 teacher RGB -> 192x192 8x student target.
            field = fields(4, 24)
            colour = teacher_decode_still(mod, teacher, field[:, None])
            frames = torch.cat([shapes(3, 384), patterns(1, 384), colour])[:, None]
            z = teacher_encode_still(mod, teacher, frames)
            z[4:] = torch.lerp(z[4:], field[:, None], torch.rand(4, 1, 1, 1, 1) * .6)
            z += torch.randn_like(z) * torch.rand(8, 1, 1, 1, 1) * .12
        else:
            # 16x16 latent -> 256x256 teacher RGB -> 128x128 8x student target.
            encoded = teacher_encode_still(mod, teacher, patterns(5, 256)[:, None])
            z = encoded + torch.randn_like(encoded) * torch.rand(5, 1, 1, 1, 1) * .17
            z = torch.cat([z, fields(11, 16)[:, None]], 0)
        rgb8 = teacher_decode_8x(mod, teacher, z)
        latent = z[:, 0].contiguous().half().float()
        target = rgb8.contiguous().half().float()
        pairs.append((torch.tanh(latent / 3) * 3, target - .5))
        if (i + 1) % 16 == 0:
            print(f"pairs {'refine' if refine else 'base'}: {i + 1}/{total}", flush=True)
    return pairs


class Block(nn.Module):
    def __init__(self, channels):
        super().__init__()
        self.branch = nn.Sequential(
            nn.Conv2d(channels, channels, 3, padding=1),
            nn.SiLU(),
            nn.Conv2d(channels, channels, 3, padding=1),
        )

    def forward(self, x):
        return x + self.branch(x)


def decoder():
    # Wider 96-ch bottleneck at 1x latent resolution for 24-ch 16x H3 latents,
    # keeping the 2x/4x/8x high-resolution stages identical to anima-mobile.
    return nn.Sequential(
        nn.Conv2d(24, 96, 3, padding=1), Block(96), Block(96),
        nn.Conv2d(96, 32 * 4, 3, padding=1), nn.PixelShuffle(2), Block(32),
        nn.Conv2d(32, 16 * 4, 3, padding=1), nn.PixelShuffle(2), Block(16),
        nn.Conv2d(16, 3 * 4, 3, padding=1), nn.PixelShuffle(2),
    )


def train(base, extra=None, initial=None):
    refine = extra is not None
    seed, steps = (233, 6000) if refine else (1229, 14000)
    torch.manual_seed(seed)
    rng = random.Random(seed)
    model = decoder().to(memory_format=torch.channels_last)
    if initial is not None:
        model.load_state_dict(initial)
    avg = deepcopy(model).requires_grad_(False)
    optimizer = torch.optim.AdamW(model.parameters(), betas=(.9, .99), weight_decay=.001)
    for step in range(1, steps + 1):
        wave = 1 + math.cos(math.pi * step / steps)
        optimizer.param_groups[0]["lr"] = .000015 + .00011 * wave if refine else .00004 + .00048 * wave
        if not refine:
            z, y = rng.choice(base)
            ids = rng.sample(range(5), 5) + rng.sample(range(5, 16), 3)
        elif step % 5 == 0:
            z, y = rng.choice(base)
            ids = rng.sample(range(16), 8)
        else:
            z, y = rng.choice(extra[:min(len(extra), 36 + step // 180)])
            ids = rng.sample(range(8), 4)
        latent = z[ids].to(memory_format=torch.channels_last)
        target = y[ids].to(memory_format=torch.channels_last)
        error = model(latent) - target
        border = 20 if refine else 16
        crop = error[:, :, border:-border, border:-border]
        a, b, c, d = (.74, .12, .35, .07) if refine else (.72, .18, .3, .05)
        loss = a * crop.abs().mean() + b * error.abs().mean() + c * crop.square().mean()
        loss += d * ((crop[:, :, 1:] - crop[:, :, :-1]).abs().mean()
                     + (crop[:, :, :, 1:] - crop[:, :, :, :-1]).abs().mean())
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), .15)
        optimizer.step()
        with torch.no_grad():
            rate = .01 if refine else max(.01, 2 / (step + 1))
            torch._foreach_lerp_(list(avg.parameters()), list(model.parameters()), rate)
        if step % 1000 == 0:
            print(f"{'refine' if refine else 'base'} {step}/{steps} loss={loss.item():.5f}", flush=True)
    return {k: v.detach().contiguous() for k, v in avg.state_dict().items()}


if __name__ == "__main__":
    torch.set_num_threads(min(8, torch.get_num_threads()))
    source = Path(sys.argv[1])
    data = make_pairs(source)
    weights = train(data)
    weights = train(data, make_pairs(source, refine=True), weights)
    save_file(weights, sys.argv[2])
