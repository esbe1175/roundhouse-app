const assert = require("node:assert/strict");

module.exports = async ({ page }) => {
  const results = await page.locator(".rh-ambient canvas").evaluate((canvas) => {
    const gl = canvas.getContext("webgl2");
    if (!gl || gl.isContextLost()) return { error: "WebGL2 context unavailable" };
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    if (!program) return { error: "Glow program was not drawn" };
    const size = { width: canvas.width, height: canvas.height };
    const bounds = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const frame = gl.getUniform(program, gl.getUniformLocation(program, "u_frame"));
    const center = new Uint8Array(4);
    gl.readPixels(
      Math.floor(((frame[0] + frame[2]) / 2) * canvas.width),
      Math.floor(((2 - frame[1] - frame[3]) / 2) * canvas.height),
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      center,
    );
    const hiddenCenter = Array.from(center);
    gl.disable(gl.SCISSOR_TEST);
    const field = new Uint8Array(6 * 4 * 3).fill(83);
    for (let unit = 0; unit < 2; unit++) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 6, 4, gl.RGB, gl.UNSIGNED_BYTE, field);
    }
    gl.uniform1f(gl.getUniformLocation(program, "u_mix"), 1);
    gl.uniform1f(gl.getUniformLocation(program, "u_intensity"), 0.15);
    gl.uniform1f(gl.getUniformLocation(program, "u_falloff"), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const pixels = new Uint8Array(64 * 64 * 4);
    const x = Math.max(0, Math.floor((canvas.width - 64) / 2));
    const y = Math.max(0, Math.floor((canvas.height - 64) / 2));
    gl.readPixels(x, y, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const counts = {};
    let total = 0;
    let alpha = 255;
    for (let i = 0; i < pixels.length; i += 4) {
      counts[pixels[i]] = (counts[pixels[i]] || 0) + 1;
      total += pixels[i];
      alpha = Math.min(alpha, pixels[i + 3]);
    }
    const again = new Uint8Array(pixels.length);
    gl.readPixels(x, y, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, again);
    const stable = pixels.every((value, i) => value === again[i]);
    for (const [unit, value] of [40, 80].entries()) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 6, 4, gl.RGB, gl.UNSIGNED_BYTE, field.fill(value));
    }
    gl.uniform1f(gl.getUniformLocation(program, "u_intensity"), 0.5);
    const blend = [];
    for (const mix of [0, 0.5, 1]) {
      gl.uniform1f(gl.getUniformLocation(program, "u_mix"), mix);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(x, y, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) sum += pixels[i];
      blend.push(sum / (pixels.length / 4));
    }
    return {
      size,
      expected: { width: Math.round(bounds.width * ratio), height: Math.round(bounds.height * ratio) },
      values: Object.keys(counts).map(Number),
      mean: total / (pixels.length / 4),
      alpha,
      stable,
      blend,
      hiddenCenter,
      error: gl.getError(),
    };
  });
  assert.equal(results.error, 0);
  assert.deepEqual(results.size, results.expected, "glow is rasterized at physical output resolution");
  assert.deepEqual(
    results.values.sort((a, b) => a - b),
    [12, 13],
  );
  assert.ok(Math.abs(results.mean - 12.45) < 0.08, "dither preserves sub-step brightness at 15% intensity");
  assert.equal(results.alpha, 255, "output is composited onto opaque black before dithering");
  assert.deepEqual(results.hiddenCenter, [0, 0, 0, 255], "video-covered center is not shaded");
  assert.equal(results.stable, true, "blue-noise pattern is static");
  results.blend.forEach((value, index) => {
    assert.ok(Math.abs(value - (20 + index * 10)) < 0.08, "palette morph remains smooth and luminance preserving");
  });
  console.log(`PASS: full-resolution glow dither at 15%: ${results.values.join("/")}, mean ${results.mean.toFixed(3)}`);
  if (process.env.ROUNDHOUSE_BENCH_GLOW) {
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const [width, height] of [
        [1920, 1080],
        [3840, 2160],
      ]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
        const timing = await page.locator(".rh-ambient canvas").evaluate(
          async (canvas, size) => {
            const gl = canvas.getContext("webgl2");
            const program = gl.getParameter(gl.CURRENT_PROGRAM);
            const resolution = gl.getUniformLocation(program, "u_resolution");
            const intensity = gl.getUniformLocation(program, "u_intensity");
            const oldWidth = canvas.width;
            const oldHeight = canvas.height;
            canvas.width = size.width;
            canvas.height = size.height;
            gl.viewport(0, 0, size.width, size.height);
            gl.disable(gl.SCISSOR_TEST);
            gl.uniform2f(resolution, size.width, size.height);
            const intervals = [];
            const passTimes = [];
            let previous;
            try {
              for (let i = 0; i < 100; i++) {
                const now = await new Promise(requestAnimationFrame);
                const started = performance.now();
                gl.uniform1f(intensity, i % 2 ? 0.15 : 0.2);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
                gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
                if (i > 10) {
                  intervals.push(now - previous);
                  passTimes.push(performance.now() - started);
                }
                previous = now;
              }
            } finally {
              canvas.width = oldWidth;
              canvas.height = oldHeight;
              gl.viewport(0, 0, oldWidth, oldHeight);
              gl.uniform2f(resolution, oldWidth, oldHeight);
              gl.drawArrays(gl.TRIANGLES, 0, 3);
            }
            intervals.sort((a, b) => a - b);
            passTimes.sort((a, b) => a - b);
            return {
              medianFrame: intervals[Math.floor(intervals.length / 2)],
              p95Frame: intervals[Math.floor(intervals.length * 0.95)],
              medianPass: passTimes[Math.floor(passTimes.length / 2)],
              p95Pass: passTimes[Math.floor(passTimes.length * 0.95)],
              error: gl.getError(),
            };
          },
          { width, height },
        );
        console.log(
          `Glow ${width}x${height}: frame median ${timing.medianFrame.toFixed(2)}ms, p95 ${timing.p95Frame.toFixed(2)}ms; synchronized pass median ${timing.medianPass.toFixed(2)}ms, p95 ${timing.p95Pass.toFixed(2)}ms; GL error ${timing.error}`,
        );
      }
    } finally {
      await cdp.send("Emulation.clearDeviceMetricsOverride");
      await cdp.detach();
    }
  }
};
