import blueNoiseUrl from "../assets/textures/glow-blue-noise.png";
import { glowRasterSize } from "../../../shared/ambient-glow.mjs";
import { GLOW_DETAIL, GLOW_RESPONSE } from "../../../shared/glow-settings.mjs";

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_previous;
uniform sampler2D u_next;
uniform sampler2D u_noise;
uniform ivec2 u_previousGrid;
uniform ivec2 u_nextGrid;
uniform vec2 u_resolution;
uniform vec4 u_frame;
uniform vec2 u_maskScale;
uniform float u_maskExponent;
uniform float u_intensity;
uniform float u_falloff;
uniform float u_mix;
out vec4 outputColor;

vec3 samplePalette(sampler2D palette, vec2 uv, ivec2 grid) {
  // Interpolate the original 8-bit video samples in high precision. Hardware
  // filtering precision varies by driver and can quantize the glow early.
  vec2 position = uv * vec2(grid) - 0.5;
  ivec2 a = ivec2(floor(position));
  ivec2 b = a + ivec2(1);
  vec2 weight = fract(position);
  a = clamp(a, ivec2(0), grid - ivec2(1));
  b = clamp(b, ivec2(0), grid - ivec2(1));
  vec3 bottom = mix(texelFetch(palette, ivec2(a.x, a.y), 0).rgb,
                    texelFetch(palette, ivec2(b.x, a.y), 0).rgb, weight.x);
  vec3 top = mix(texelFetch(palette, ivec2(a.x, b.y), 0).rgb,
                 texelFetch(palette, ivec2(b.x, b.y), 0).rgb, weight.x);
  return mix(bottom, top, weight.y);
}

void main() {
  vec2 xy = vec2(gl_FragCoord.x / u_resolution.x, 1.0 - gl_FragCoord.y / u_resolution.y);
  // Match the original palette's overscan: the 6x4 sample field extends past
  // the player bounds, keeping the outside glow related to the video edges.
  vec2 paletteUV = vec2((xy.x * 96.0 + 40.0) / 176.0,
                        1.0 - (xy.y * 64.0 + 28.0) / 120.0);
  vec3 previous = samplePalette(u_previous, paletteUV, u_previousGrid);
  vec3 next = samplePalette(u_next, paletteUV, u_nextGrid);
  float mask = 1.0;
  if (u_falloff > 0.0) {
    vec2 distance = max(max(u_frame.xy - xy, xy - u_frame.zw), vec2(0.0)) * u_maskScale;
    mask = exp(-dot(distance, distance) * u_maskExponent);
  }
  vec3 color = mix(previous, next, u_mix) * u_intensity * mask;
  // This is the last color operation. One rank per physical output pixel,
  // fixed in time, disperses quantization without a post-dither alpha blend.
  ivec2 noisePixel = ivec2(gl_FragCoord.xy) & 63;
  float noise = texelFetch(u_noise, noisePixel, 0).r - 0.5;
  outputColor = vec4(clamp(color + noise / 255.0, 0.0, 1.0), 1.0);
}`;

function shader(gl, kind, source) {
  const result = gl.createShader(kind);
  gl.shaderSource(result, source);
  gl.compileShader(result);
  if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) {
    const error = gl.getShaderInfoLog(result);
    gl.deleteShader(result);
    throw new Error(`Glow shader: ${error}`);
  }
  return result;
}

function program(gl) {
  const vertex = shader(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = shader(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const result = gl.createProgram();
  gl.attachShader(result, vertex);
  gl.attachShader(result, fragment);
  gl.linkProgram(result);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(result, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(result);
    gl.deleteProgram(result);
    throw new Error(`Glow program: ${error}`);
  }
  return result;
}

function paletteBytes(colors, columns, rows) {
  const bytes = new Uint8Array(columns * rows * 3);
  // Typed texture uploads start with the bottom row in WebGL.
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) bytes.set(colors[(rows - 1 - y) * columns + x], (y * columns + x) * 3);
  return bytes;
}

function remapPalette(bytes, source, target) {
  const mapped = new Uint8Array(target.columns * target.rows * 3);
  for (let y = 0; y < target.rows; y++) {
    const sy = ((y + 0.5) * source.rows) / target.rows - 0.5;
    const y0 = Math.max(0, Math.min(source.rows - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(source.rows - 1, Math.floor(sy) + 1));
    const fy = Math.max(0, Math.min(1, sy - Math.floor(sy)));
    for (let x = 0; x < target.columns; x++) {
      const sx = ((x + 0.5) * source.columns) / target.columns - 0.5;
      const x0 = Math.max(0, Math.min(source.columns - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(source.columns - 1, Math.floor(sx) + 1));
      const fx = Math.max(0, Math.min(1, sx - Math.floor(sx)));
      for (let channel = 0; channel < 3; channel++) {
        const at = (column, row) => bytes[(row * source.columns + column) * 3 + channel];
        const bottom = at(x0, y0) * (1 - fx) + at(x1, y0) * fx;
        const top = at(x0, y1) * (1 - fx) + at(x1, y1) * fx;
        mapped[(y * target.columns + x) * 3 + channel] = Math.round(bottom * (1 - fy) + top * fy);
      }
    }
  }
  return mapped;
}

function paletteTexture(gl) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const largest = GLOW_DETAIL[GLOW_DETAIL.length - 1];
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, largest.columns, largest.rows, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
  return texture;
}

export async function createGlowRenderer(canvas, onFailure) {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: "low-power",
    preserveDrawingBuffer: true,
  });
  if (!gl) throw new Error("WebGL2 is unavailable");
  const image = new Image();
  image.src = blueNoiseUrl;
  await image.decode();
  if (image.naturalWidth !== 64 || image.naturalHeight !== 64) throw new Error("Invalid glow noise texture");

  const glProgram = program(gl);
  const vao = gl.createVertexArray();
  const previousTexture = paletteTexture(gl);
  const nextTexture = paletteTexture(gl);
  const noiseTexture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, noiseTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.useProgram(glProgram);
  gl.bindVertexArray(vao);
  const uniforms = Object.fromEntries(
    [
      "previous",
      "next",
      "noise",
      "previousGrid",
      "nextGrid",
      "resolution",
      "frame",
      "maskScale",
      "maskExponent",
      "intensity",
      "falloff",
      "mix",
    ].map((name) => [name, gl.getUniformLocation(glProgram, `u_${name}`)]),
  );
  gl.uniform1i(uniforms.previous, 0);
  gl.uniform1i(uniforms.next, 1);
  gl.uniform1i(uniforms.noise, 2);
  for (const [unit, texture] of [previousTexture, nextTexture, noiseTexture].entries()) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const maxSize = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);

  let previous = null;
  let next = null;
  let previousGrid = null;
  let nextGrid = null;
  let started = 0;
  let morphMs = GLOW_RESPONSE[0].morphMs;
  let raf = 0;
  let lastDraw = -Infinity;
  let disposed = false;
  let dirty = true;
  let clearNeeded = true;
  let settings = { intensity: 0, falloff: 0, frame: null, width: 0, height: 0 };
  const upload = (unit, texture, bytes, grid) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, grid.columns, grid.rows, gl.RGB, gl.UNSIGNED_BYTE, bytes);
  };
  const progress = (now) => Math.min(1, Math.max(0, (now - started) / morphMs));
  const draw = (now) => {
    raf = 0;
    if (disposed || !next || document.hidden) return;
    const running = progress(now) < 1;
    // A color morph needs smooth timing, but 4K does not need 60 full-screen
    // shader passes per second. Nothing is rendered after the morph settles.
    const interval = canvas.width * canvas.height > 3_000_000 ? 1000 / 30 : 1000 / 60;
    if (running && now - lastDraw < interval - 2) {
      raf = requestAnimationFrame(draw);
      return;
    }
    lastDraw = now;
    // Cap the work on very high DPI or multi-monitor surfaces. At that scale
    // the browser upsamples the opaque canvas; full 4K still stays native.
    const { width, height } = glowRasterSize(settings.width, settings.height, window.devicePixelRatio || 1, maxSize);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      clearNeeded = true;
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(glProgram);
    gl.bindVertexArray(vao);
    if (dirty) {
      const frame = settings.frame || { left: 0, top: 0, right: 1, bottom: 1 };
      const aspect = settings.width / Math.max(1, settings.height);
      const unit = Math.min((frame.right - frame.left) * aspect, frame.bottom - frame.top);
      const safeUnit = unit > 0 ? unit : 1;
      const falloff = settings.frame && unit > 0 ? settings.falloff : 0;
      const spread = 0.025 + 0.8 * (1 - falloff / 100) ** 2;
      gl.uniform2f(uniforms.resolution, width, height);
      gl.uniform4f(uniforms.frame, frame.left, frame.top, frame.right, frame.bottom);
      gl.uniform2f(uniforms.maskScale, aspect / safeUnit, 1 / safeUnit);
      gl.uniform1f(uniforms.maskExponent, 1 / (2 * spread * spread));
      gl.uniform1f(uniforms.intensity, settings.intensity / 100);
      gl.uniform1f(uniforms.falloff, falloff);
      gl.uniform2i(uniforms.previousGrid, previousGrid.columns, previousGrid.rows);
      gl.uniform2i(uniforms.nextGrid, nextGrid.columns, nextGrid.rows);
      dirty = false;
    }
    gl.uniform1f(uniforms.mix, progress(now));
    if (clearNeeded) {
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      clearNeeded = false;
    }
    const frame = settings.frame;
    if (!frame || frame.right <= frame.left || frame.bottom <= frame.top) {
      gl.disable(gl.SCISSOR_TEST);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      // The child video window covers the frame. Draw only the exposed bars;
      // keep a one-pixel overlap at each edge to avoid a black seam.
      const left = Math.min(width, Math.max(0, Math.ceil(frame.left * width) + 1));
      const right = Math.min(width, Math.max(0, Math.floor(frame.right * width) - 1));
      const bottom = Math.min(height, Math.max(0, Math.ceil((1 - frame.bottom) * height) + 1));
      const top = Math.min(height, Math.max(0, Math.floor((1 - frame.top) * height) - 1));
      gl.enable(gl.SCISSOR_TEST);
      for (const [x, y, w, h] of [
        [0, 0, left, height],
        [right, 0, width - right, height],
        [left, 0, Math.max(0, right - left), bottom],
        [left, top, Math.max(0, right - left), height - top],
      ]) {
        if (w > 0 && h > 0) {
          gl.scissor(x, y, w, h);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }
    }
    if (gl.isContextLost()) {
      onFailure();
      return;
    }
    if (running) raf = requestAnimationFrame(draw);
  };
  const requestDraw = () => {
    if (!disposed && !raf) raf = requestAnimationFrame(draw);
  };
  const onVisible = () => {
    if (!document.hidden) requestDraw();
  };
  document.addEventListener("visibilitychange", onVisible);

  return {
    palette(colors, columns, rows, response) {
      const now = performance.now();
      const grid = { columns, rows };
      const bytes = paletteBytes(colors, columns, rows);
      if (next && nextGrid.columns === columns && nextGrid.rows === rows) {
        const fraction = progress(now);
        for (let i = 0; i < bytes.length; i++)
          previous[i] = Math.round(previous[i] * (1 - fraction) + next[i] * fraction);
      } else if (next) {
        const fraction = progress(now);
        const old = remapPalette(previous, previousGrid, grid);
        const recent = remapPalette(next, nextGrid, grid);
        previous = old.map((value, i) => Math.round(value * (1 - fraction) + recent[i] * fraction));
        previousGrid = grid;
      } else {
        previous = bytes.slice();
        previousGrid = grid;
      }
      next = bytes;
      nextGrid = grid;
      upload(0, previousTexture, previous, previousGrid);
      upload(1, nextTexture, next, nextGrid);
      started = now;
      morphMs = GLOW_RESPONSE[response]?.morphMs || GLOW_RESPONSE[0].morphMs;
      dirty = true;
      requestDraw();
    },
    configure(value) {
      const oldFrame = settings.frame;
      if (
        value.width !== settings.width ||
        value.height !== settings.height ||
        ["left", "top", "right", "bottom"].some((key) => value.frame?.[key] !== oldFrame?.[key])
      )
        clearNeeded = true;
      settings = value;
      dirty = true;
      requestDraw();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisible);
      gl.deleteTexture(previousTexture);
      gl.deleteTexture(nextTexture);
      gl.deleteTexture(noiseTexture);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(glProgram);
    },
  };
}
