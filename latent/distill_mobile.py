"""Developer-only recipe for the bundled low-power Anima decoder.

Distil the single-image output of madebyollin/taehv (MIT) from procedural
tensors. No external image dataset, prompts or saved latents are inputs.
sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29, AFPL v9.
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
    code, weights = folder / "taehv.py", folder / "taew2_1.safetensors"
    if hashlib.sha256(code.read_bytes()).hexdigest() != "99545f093b36c16297ad182ce18a5dce2ebc98bb611f5e8dfa2dce431ba39ce2":
        raise ValueError("Unexpected taehv.py revision")
    if hashlib.sha256(weights.read_bytes()).hexdigest() != "04766eac0221b5390b985ae3fdcca652cbb4b1e8b82b28ea7ff89dfad1b1a93f":
        raise ValueError("Unexpected TAEW2.1 checkpoint")
    spec = importlib.util.spec_from_file_location("taehv", code)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.TAEHV(str(weights)).eval()


def noise(batch, n, channels, k):
    grid = torch.randn(batch, channels, k, k)
    return F.interpolate(grid, (n, n), mode="bilinear", align_corners=False)


def fields(batch, n):
    shape = (batch, 16, 1, 1)
    z = .35 * torch.randn(shape) + (
        noise(batch, n, 16, 3) * .9 + noise(batch, n, 16, 7) * .8
        + noise(batch, n, 16, n) * torch.rand(shape) * .85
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
def make_pairs(folder, refine=False, count=None):
    torch.manual_seed(1829 if refine else 32029)
    teacher = load_teacher(folder)
    pairs = []
    for _ in range(count or (64 if refine else 96)):
        if refine:
            # Mix texture, sharp contours and latents projected through the teacher.
            field = fields(4, 24)
            colour = teacher.decode_video(field[:, None], show_progress_bar=False)
            frames = torch.cat([shapes(3, 192), patterns(1, 192), colour[:, 0]])[:, None]
            z = teacher.encode_video(frames, show_progress_bar=False)
            z[4:] = torch.lerp(z[4:], field[:, None], torch.rand(4, 1, 1, 1, 1) * .6)
            z += torch.randn_like(z) * torch.rand(8, 1, 1, 1, 1) * .12
        else:
            encoded = teacher.encode_video(patterns(5, 128)[:, None], show_progress_bar=False)
            z = encoded + torch.randn_like(encoded) * torch.rand(5, 1, 1, 1, 1) * .17
            z = torch.cat([z, fields(11, 16)[:, None]], 0)
        rgb = teacher.decode_video(z, show_progress_bar=False)
        # Reproduce the half-precision training cache without saving it.
        latent = z[:, 0].contiguous().half().float()
        target = rgb[:, 0].contiguous().half().float()
        pairs.append((torch.tanh(latent / 3) * 3, target - .5))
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
    return nn.Sequential(
        nn.Conv2d(16, 64, 3, padding=1), Block(64), Block(64),
        nn.Conv2d(64, 32 * 4, 3, padding=1), nn.PixelShuffle(2), Block(32),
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
            z, y = rng.choice(extra[:36 + step // 180])
            ids = rng.sample(range(8), 4)
        latent = z[ids].to(memory_format=torch.channels_last)
        target = y[ids].to(memory_format=torch.channels_last)
        error = model(latent) - target
        # Give more weight to the centres of overlapping tiles and preserve edges.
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
            print(step, "/", steps, flush=True)
    return {k: v.detach().contiguous() for k, v in avg.state_dict().items()}


if __name__ == "__main__":
    torch.set_num_threads(4)
    source = Path(sys.argv[1])
    data = make_pairs(source)
    weights = train(data)
    weights = train(data, make_pairs(source, refine=True), weights)
    save_file(weights, sys.argv[2])
