const assert = require("node:assert/strict");

// Capture the synthetic fixture's actual DWM composition. Playwright page
// screenshots contain neither the native MPV HWND nor its owned overlay window.
// Only this isolated application's client pixels are saved or returned.
module.exports = async ({ app, page, output, points, frames = 1, intervalMs = 0, auditOutput }) => {
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  return app.evaluate(
    async ({ app, BrowserWindow, desktopCapturer, screen }, options) => {
      const requireMain = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json");
      const fs = requireMain("node:fs");
      const path = requireMain("node:path");
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      const host = requireMain(
        app.isPackaged
          ? process.resourcesPath + "/native/roundhouse_host.node"
          : app.getAppPath() + "/native/build/Release/roundhouse_host.node",
      );
      const previous = main.isAlwaysOnTop();
      main.setAlwaysOnTop(true, "screen-saver");
      main.show();
      main.moveTop();
      main.focus();
      try {
        await new Promise((resolve) => setTimeout(resolve, 150));
        const geometry = host.geometry(0, 0, main.getNativeWindowHandle());
        const display = screen.getDisplayMatching(main.getBounds());
        const samples = [];
        let auditSaved = false;
        let image;
        for (let frame = 0; frame < options.frames; frame++) {
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: geometry.monitorWidth, height: geometry.monitorHeight },
          });
          const source = sources.find((item) => item.display_id === String(display.id));
          if (!source || source.thumbnail.isEmpty()) throw new Error("Synthetic fixture display cannot be captured.");
          const size = source.thumbnail.getSize();
          const scaleX = size.width / geometry.monitorWidth;
          const scaleY = size.height / geometry.monitorHeight;
          const crop = {
            x: Math.round((geometry.screenX - geometry.monitorX) * scaleX),
            y: Math.round((geometry.screenY - geometry.monitorY) * scaleY),
            width: Math.round(geometry.width * scaleX),
            height: Math.round(geometry.height * scaleY),
          };
          if (crop.x < 0 || crop.y < 0 || crop.x + crop.width > size.width || crop.y + crop.height > size.height)
            throw new Error("Synthetic fixture must fit within its display before capture.");
          image = source.thumbnail.crop(crop);
          const imageSize = image.getSize();
          const bitmap = image.toBitmap();
          const pixels = Object.fromEntries(
            Object.entries(options.points).map(([name, point]) => {
              const x = Math.round((point.x / options.viewport.width) * imageSize.width);
              const y = Math.round((point.y / options.viewport.height) * imageSize.height);
              if (x < 0 || y < 0 || x >= imageSize.width || y >= imageSize.height)
                throw new Error("Synthetic fixture capture point is outside the application.");
              const offset = (y * imageSize.width + x) * 4;
              return [name, [...bitmap.subarray(offset, offset + 3)]]; // NativeImage BGRA.
            }),
          );
          const ownedWindows = BrowserWindow.getAllWindows().map((item) => ({
            id: item.id,
            parent: item.getParentWindow()?.id,
            topmost: item.isAlwaysOnTop(),
            visible: item.isVisible(),
            bounds: item.getBounds(),
          }));
          samples.push({
            at: performance.now(),
            pixels,
            size: imageSize,
            ownedWindows,
            points: options.points,
            viewport: options.viewport,
          });
          if (options.auditOutput && !auditSaved && Object.values(pixels).some((pixel) => Math.max(...pixel) < 100)) {
            fs.writeFileSync(path.resolve(options.auditOutput), image.toPNG());
            const handle = main.getNativeWindowHandle().readBigUInt64LE(0).toString();
            const ownSources = await desktopCapturer.getSources({
              types: ["window"],
              thumbnailSize: { width: geometry.width, height: geometry.height },
            });
            const ownSource = ownSources.find((item) => item.id.split(":")[1] === handle);
            if (ownSource && !ownSource.thumbnail.isEmpty()) {
              const owned = ownSource.thumbnail;
              const ownSize = owned.getSize(),
                ownBytes = owned.toBitmap();
              samples.at(-1).ownPixels = Object.fromEntries(
                Object.entries(options.points).map(([name, point]) => {
                  const x = Math.round((point.x / options.viewport.width) * ownSize.width);
                  const y = Math.round((point.y / options.viewport.height) * ownSize.height);
                  const offset = (y * ownSize.width + x) * 4;
                  return [name, [...ownBytes.subarray(offset, offset + 3)]];
                }),
              );
              fs.writeFileSync(path.resolve(options.auditOutput + ".owned.png"), owned.toPNG());
            }
            auditSaved = true;
          }
          if (options.intervalMs && frame + 1 < options.frames)
            await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
        }
        if (options.output) fs.writeFileSync(path.resolve(options.output), image.toPNG());
        return { ...samples.at(-1), frames: samples };
      } finally {
        main.setAlwaysOnTop(previous);
      }
    },
    { viewport, output, points, frames, intervalMs, auditOutput },
  );
};

module.exports.assertBlue = (pixel, description, minimum = 35) => {
  assert.ok(
    pixel[0] > minimum && pixel[0] > pixel[1] * 1.6 && pixel[0] > pixel[2] * 1.6,
    `${description} retains the underlying blue GPU video: ${pixel}`,
  );
};
