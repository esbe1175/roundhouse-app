# Ambient glow pipeline

The MPV script divides a decoded video frame into a grid. Each cell averages
nine spaced pixels (a 3×3 pattern within the cell). Color detail offers 6×4,
8×6, and 10×6 grids, with 24, 48, and 60 output colors. The main process
validates the payload and adapts the sample interval to measured readback and
cleanup time. Balanced preserves the original 2–5 second schedule; Quick
starts at 1.25 seconds, and Live at 0.75 seconds. The faster settings back
off when capture becomes expensive. Capture stops while the player is hidden,
paused, or idle. No full video frame crosses IPC.

The renderer keeps the previous and next palettes as two tiny RGB textures.
First-run and Reset defaults are 30% intensity and 45% distance falloff.
Balanced uses a 1.8-second morph; Quick uses 1 second, and Live uses 0.6 seconds.
During a morph, a WebGL2 fragment shader interpolates their original
8-bit stops in high precision, blends the palettes, applies intensity and the
analytic Gaussian falloff, composites onto opaque black, and adds a fixed
64×64 blue-noise threshold immediately before the output is quantized. There
is no low-resolution 8-bit blurred image or alpha blend after the dither.

The blue-noise asset is generated deterministically by
`scripts/generate-glow-blue-noise.py` with NumPy, SciPy, and Pillow. It is
4.2 kB in the app. The shader samples it with integer physical-pixel
coordinates; it does not change across frames. The texture's low-frequency
power below radius 6 is under 0.1% of its power at radii 12–24.

The shader uses four scissor rectangles to shade only the exposed bars around
the native video window. It clears the covered center to opaque black when
geometry changes. MPV's `screenshot-raw` still reads the full decoded frame;
the bar-only optimization reduces GPU shading, not frame readback.

The WebGL canvas redraws only while its palette is morphing or when settings,
window size, display scale, or visibility change. It targets 60 fps below 3
million pixels and 30 fps above that. A 3840×2160 pixel budget limits GPU
work on very high DPI surfaces; Chromium scales the opaque result there. If
WebGL2 or the texture fails, the original canvas/SVG glow remains available.

Validation uses the isolated desktop fixture. Its WebGL test checks the actual
8-bit framebuffer at a deliberately low 15% intensity: a value of 83/255 must produce
both 12 and 13, with mean close to 12.45, stable noise, and fully opaque
alpha. In PowerShell, `$env:ROUNDHOUSE_BENCH_GLOW='1'; npm run test:desktop`
additionally reports
1080p and 4K frame pacing and synchronized pass times. Native tests measure
the MPV readback and sampling cost independently.
