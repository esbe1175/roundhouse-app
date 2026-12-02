from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter
from PIL import Image

# Deterministic void-and-cluster rank texture. Thresholds at every density
# retain a dispersed pattern; the final ranks give uniform [0, 1) dither.
n = 64
count = n * n
rng = np.random.default_rng(0x52484F55)
pattern = np.zeros((n, n), dtype=bool)
pattern.flat[rng.permutation(count)[:count // 2]] = True

def density(bits):
    return gaussian_filter(bits.astype(np.float32), 1.5, mode="wrap")

for _ in range(2500):
    field = density(pattern)
    cluster = np.argmax(np.where(pattern, field, -np.inf))
    void = np.argmin(np.where(~pattern, field, np.inf))
    if field.flat[cluster] <= field.flat[void]:
        break
    pattern.flat[cluster] = False
    pattern.flat[void] = True

ranks = np.zeros((n, n), dtype=np.uint16)
initial = pattern.copy()
for rank in range(count // 2 - 1, -1, -1):
    field = density(pattern)
    cluster = np.argmax(np.where(pattern, field, -np.inf))
    ranks.flat[cluster] = rank
    pattern.flat[cluster] = False
pattern = initial
for rank in range(count // 2, count):
    field = density(pattern)
    void = np.argmin(np.where(~pattern, field, np.inf))
    ranks.flat[void] = rank
    pattern.flat[void] = True

pixels = np.floor((ranks.astype(np.float32) + 0.5) * 256 / count).astype(np.uint8)
texture = Path(__file__).resolve().parents[1] / "standalone/renderer/src/assets/textures/glow-blue-noise.png"
Image.fromarray(pixels).save(texture, optimize=True)
