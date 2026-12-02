// Run with Electron; exercises actual MPV, a real child HWND, and synthetic video.
const { app, BrowserWindow, desktopCapturer, screen } = require("electron");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const assert = require("node:assert/strict");
const fs = require("node:fs");
app.commandLine.appendSwitch("force-device-scale-factor", process.env.ROUNDHOUSE_TEST_SCALE || "1");
let child, ipc, host, window, secondChild, secondIPC, secondHost, overlay;
app.whenReady().then(async () => {
  try {
    const { MpvIPC } = await import(pathToFileURL(path.resolve("standalone/main/player/mpv-ipc.mjs")).href);
    window = new BrowserWindow({
      width: 1100,
      height: 700,
      frame: false,
      show: false,
      webPreferences: { sandbox: true },
    });
    await window.loadURL(
      'data:text/html,<body style="background:%230b1610;color:white">Native player integration test</body>',
    );
    host = require("../native/build/Release/roundhouse_host.node");
    const hwnd = host.create(window.getNativeWindowHandle());
    assert.ok(hwnd > 0);
    host.bounds(20, 30, 640, 360, true);
    const fullGeometry = host.geometry();
    host.bounds(20, 30, 640, 360, true, 40, 48);
    const overlayGeometry = host.geometry();
    assert.equal(overlayGeometry.width, fullGeometry.width);
    assert.equal(overlayGeometry.height, fullGeometry.height);
    const scale = fullGeometry.width / 640;
    assert.equal(overlayGeometry.top, Math.floor(40 * scale));
    assert.equal(overlayGeometry.bottom, fullGeometry.height - Math.floor(48 * scale));
    host.bounds(20, 30, 640, 360, true, 0, 0);
    assert.equal(host.geometry().top, 0);
    assert.equal(host.geometry().bottom, fullGeometry.height);
    host.bounds(20, 30, 640, 360, true, 40, 48, 0.2, 0, 0.8, 1);
    assert.equal(host.geometry().left, Math.floor(fullGeometry.width * 0.2));
    assert.equal(host.geometry().right, Math.floor(fullGeometry.width * 0.8));
    assert.equal(host.geometry().width, fullGeometry.width);
    host.bounds(20, 30, 640, 360, true, 40, 48, 0, 0, 1, 1, [500, 120, 120, 180]);
    assert.equal(host.geometry(550, 200).contains, false, "menu rectangle must reveal Chromium");
    assert.equal(host.geometry(200, 200).contains, true, "video beside menu must remain visible");
    assert.equal(host.geometry(550, 100).contains, true, "video above menu must remain visible");
    assert.equal(host.geometry().width, fullGeometry.width);
    assert.equal(host.geometry().height, fullGeometry.height);
    host.bounds(20, 30, 640, 360, true, 0, 0, 0, 0, 1, 1, [], 12);
    assert.equal(host.geometry(0, 0).contains, false, "rounded mini player hides square corners");
    assert.equal(host.geometry(320, 180).contains, true, "rounded mini player retains its video center");
    host.bounds(20, 30, 640, 360, true, 0, 0);
    assert.equal(host.geometry(550, 200).contains, true, "closing menu restores its video region");
    const pipe = `\\\\.\\pipe\\roundhouse-test-${process.pid}`;
    child = spawn(
      path.resolve("resources/mpv/mpv.exe"),
      [
        `--wid=${hwnd}`,
        `--input-ipc-server=${pipe}`,
        "--idle=yes",
        "--force-window=yes",
        "--no-config",
        "--no-terminal",
        "--osc=no",
        "--input-cursor-passthrough=yes",
        `--script=${path.resolve("resources/player/ambient.lua")}`,
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    ipc = new MpvIPC();
    await ipc.connect(pipe);
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("MPV never loaded the synthetic source")), 10000);
      ipc.onEvent = (e) => {
        if (e.event === "file-loaded") {
          clearTimeout(timer);
          resolve();
        }
      };
    });
    await ipc.command(["loadfile", "av://lavfi:testsrc=size=1920x1080:rate=30", "replace"]);
    await loaded;
    assert.equal(await ipc.command(["get_property", "width"]), 1920);
    await ipc.command(["set_property", "pause", true]);
    assert.equal(await ipc.command(["get_property", "pause"]), true);
    await ipc.command(["set_property", "volume", 37]);
    assert.equal(await ipc.command(["get_property", "volume"]), 37);
    await ipc.command(["set_property", "mute", true]);
    assert.equal(await ipc.command(["get_property", "mute"]), true);

    // A translucent Chromium rail must blend the actual GPU video underneath,
    // rather than revealing the main document's opaque background in a hole.
    await ipc.command(["loadfile", "av://lavfi:color=c=blue:size=640x360:rate=30", "replace"]);
    await ipc.command(["set_property", "pause", false]);
    host.bounds(20, 30, 640, 360, true, 0, 0);
    overlay = new BrowserWindow({
      parent: window,
      ...window.getContentBounds(),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await overlay.loadURL(
      `data:text/html,${encodeURIComponent(
        '<body style="margin:0;background:transparent"><button id="rail" style="position:absolute;left:20px;top:342px;width:640px;height:48px;border:0;background:rgba(0,0,0,.5);color:white" onclick="this.dataset.clicked=\'yes\'">Controls</button></body>',
      )}`,
    );
    assert.throws(() => host.overlayRegions(overlay.getNativeWindowHandle(), [0, 0, 20]), /Invalid overlay rectangles/);
    assert.throws(
      () => host.overlayRegions(overlay.getNativeWindowHandle(), [0, -1, 20, 20]),
      /Invalid overlay rectangle/,
    );
    assert.throws(() => host.overlayRegions(Buffer.alloc(8), []), /Invalid overlay window/);
    host.overlayRegions(overlay.getNativeWindowHandle(), [20, 342, 640, 48]);
    // Keep this short synthetic capture above unrelated desktop activity.
    // No live account or other application's pixels are included in the crop.
    window.setAlwaysOnTop(true, "screen-saver");
    window.showInactive();
    window.moveTop();
    window.focus();
    overlay.setBounds(window.getContentBounds());
    const parentGeometry = host.geometry(0, 0, window.getNativeWindowHandle());
    // Electron's forced test scale changes Chromium pixels without changing
    // GetDpiForWindow. Account for that synthetic difference explicitly.
    const compositingScale = (await overlay.webContents.executeJavaScript("devicePixelRatio")) / scale;
    host.bounds(
      20 * compositingScale,
      30 * compositingScale,
      640 * compositingScale,
      360 * compositingScale,
      true,
      0,
      0,
    );
    host.overlayRegions(
      overlay.getNativeWindowHandle(),
      [20, 342, 640, 48].map((value) => value * compositingScale),
    );
    overlay.showInactive();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const capture = async () => {
      const display = screen.getDisplayMatching(window.getBounds());
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: {
          width: parentGeometry.monitorWidth,
          height: parentGeometry.monitorHeight,
        },
      });
      const source = sources.find((item) => item.display_id === String(display.id));
      assert.ok(source && !source.thumbnail.isEmpty(), "fixture display is capturable");
      const size = source.thumbnail.getSize(),
        bitmap = source.thumbnail.toBitmap(),
        content = {
          x: parentGeometry.screenX,
          y: parentGeometry.screenY,
          width: parentGeometry.width,
          height: parentGeometry.height,
        };
      const pixel = (x, y) => {
        const atX = Math.round(
            ((content.x - parentGeometry.monitorX + x * scale * compositingScale) / parentGeometry.monitorWidth) *
              size.width,
          ),
          atY = Math.round(
            ((content.y - parentGeometry.monitorY + y * scale * compositingScale) / parentGeometry.monitorHeight) *
              size.height,
          );
        const at = (atY * size.width + atX) * 4;
        return [...bitmap.subarray(at, at + 3)]; // NativeImage bitmap is BGRA.
      };
      return {
        pixel,
        image: source.thumbnail,
        display: {
          bounds: {
            x: parentGeometry.monitorX,
            y: parentGeometry.monitorY,
            width: parentGeometry.monitorWidth,
            height: parentGeometry.monitorHeight,
          },
        },
        content,
        size,
      };
    };
    const blended = await capture(),
      plain = blended.pixel(40, 300),
      rail = blended.pixel(40, 355);
    const cropScaleX = blended.size.width / blended.display.bounds.width,
      cropScaleY = blended.size.height / blended.display.bounds.height;
    const cropped = blended.image.crop({
      x: Math.round((blended.content.x - blended.display.bounds.x) * cropScaleX),
      y: Math.round((blended.content.y - blended.display.bounds.y) * cropScaleY),
      width: Math.round(blended.content.width * cropScaleX),
      height: Math.round(blended.content.height * cropScaleY),
    });
    fs.writeFileSync(
      path.resolve(`.cache/native-video-overlay-${process.env.ROUNDHOUSE_TEST_SCALE || "1"}.png`),
      cropped.toPNG(),
    );
    // Wide-gamut/HDR displays can tone-map saturated blue during desktop
    // capture. Compare dominant hue and relative brightness instead of exact
    // 8-bit RGB; a cutout showing the green main page cannot satisfy this.
    const brightness = (pixel) => pixel.reduce((sum, value) => sum + value, 0);
    assert.ok(
      plain[0] > 180 && plain[0] > plain[1] * 2 && plain[0] > plain[2] * 2,
      `source video stays blue: ${plain}`,
    );
    assert.ok(
      rail[0] > 70 &&
        rail[0] > rail[1] * 2 &&
        rail[0] > rail[2] * 2 &&
        brightness(rail) < brightness(plain) * 0.9 &&
        brightness(rail) > brightness(plain) * 0.3,
      `rail blends underlying blue video instead of black main page: ${rail}`,
    );
    // Ambient samples and UI updates can submit the same bounds repeatedly.
    // These calls must not repaint/move/reclip a running GPU video surface.
    const beforeSteady = host.geometry();
    const repeat = setInterval(
      () =>
        host.bounds(
          20 * compositingScale,
          30 * compositingScale,
          640 * compositingScale,
          360 * compositingScale,
          true,
          0,
          0,
        ),
      10,
    );
    try {
      for (let frame = 0; frame < 8; frame++) {
        const sample = await capture();
        const pixel = sample.pixel(40, 300);
        assert.ok(
          pixel[0] > 180 && pixel[0] > pixel[1] * 2 && pixel[0] > pixel[2] * 2,
          `steady native frame ${frame} stays blue while duplicate bounds arrive: ${pixel}`,
        );
      }
    } finally {
      clearInterval(repeat);
    }
    const afterSteady = host.geometry();
    assert.ok(
      afterSteady.boundsCalls > beforeSteady.boundsCalls + 5,
      "Repeated native bounds regression exercises the actual addon",
    );
    for (const key of ["positionUpdates", "regionUpdates", "visibilityUpdates"])
      assert.equal(afterSteady[key], beforeSteady[key], `Repeated unchanged native bounds produce no ${key}`);
    console.log(
      `PASS: repeated identical native bounds retain GPU frames without move/region/visibility mutations; ${afterSteady.boundsCalls - beforeSteady.boundsCalls} calls`,
    );
    console.log(
      "Native steady-frame paint metrics:",
      Object.fromEntries(
        ["paintCount", "eraseCount", "suppressedErases"].map((key) => [key, afterSteady[key] - beforeSteady[key]]),
      ),
    );
    overlay.webContents.sendInputEvent({ type: "mouseDown", x: 40, y: 355, button: "left", clickCount: 1 });
    overlay.webContents.sendInputEvent({ type: "mouseUp", x: 40, y: 355, button: "left", clickCount: 1 });
    assert.equal(await overlay.webContents.executeJavaScript("document.getElementById('rail').dataset.clicked"), "yes");
    assert.equal(
      host.geometry(40 * compositingScale, 355 * compositingScale).contains,
      true,
      "rail does not remove video pixels",
    );
    host.overlayRegions(overlay.getNativeWindowHandle(), []);
    overlay.hide();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const hidden = await capture();
    assert.ok(hidden.pixel(40, 355)[0] > 180, "hiding rail restores the unobscured blue video");
    overlay.destroy();
    overlay = null;
    window.setAlwaysOnTop(false);
    await ipc.command(["loadfile", "av://lavfi:testsrc=size=1920x1080:rate=30", "replace"]);
    for (let attempt = 0; attempt < 30; attempt++) {
      if ((await ipc.command(["get_property", "width"]).catch(() => 0)) === 1920) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await ipc.command(["set_property", "pause", true]);
    for (const rect of [
      [20, 30, 800, 450],
      [0, 0, 420, 240],
      [0, 0, 1100, 650],
    ]) {
      host.bounds(...rect, true);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    host.bounds(0, 0, 1100, 650, false);
    host.bounds(20, 30, 640, 360, true);
    const screenshot = path.resolve(`.cache/mpv-test-${process.env.ROUNDHOUSE_TEST_SCALE || "1"}.png`);
    await ipc.command(["screenshot-to-file", screenshot, "video"]);
    assert.ok(fs.statSync(screenshot).size > 1000);
    await ipc.command(["script-message", "roundhouse-ambient-sample"]);
    let ambient;
    for (let attempt = 0; attempt < 30; attempt++) {
      ambient = await ipc.command(["get_property", "user-data/roundhouse/ambient"]).catch(() => null);
      if (ambient?.colors) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(ambient?.colors.length, 24);
    assert.ok(ambient.colors.some(([r, g, b]) => r !== g || g !== b));
    assert.ok(JSON.stringify(ambient).length < 1024);
    console.log(
      `1080p ambient frame readback + sampling: ${ambient.sampleMs.toFixed(2)}ms, ${JSON.stringify(ambient).length} bytes over IPC`,
    );
    await ipc.command(["script-message", "roundhouse-ambient-sample", "10", "6"]);
    let rich;
    for (let attempt = 0; attempt < 30; attempt++) {
      rich = await ipc.command(["get_property", "user-data/roundhouse/ambient"]).catch(() => null);
      if (rich?.sampleId > ambient.sampleId) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(rich?.columns, 10);
    assert.equal(rich?.rows, 6);
    assert.equal(rich?.colors.length, 60);
    assert.ok(JSON.stringify(rich).length < 2048);
    // A second native surface and MPV must not replace or control the first one.
    secondHost = require("../native/build/Release/roundhouse_host.node").createInstance();
    const secondHandle = secondHost.create(window.getNativeWindowHandle());
    assert.notEqual(secondHandle, hwnd);
    secondHost.bounds(680, 30, 320, 180, true);
    assert.equal(host.geometry().width, fullGeometry.width);
    assert.equal(secondHost.geometry().width, Math.floor(320 * scale));
    host.bounds(0, 0, 1000 / 3, 200, true);
    secondHost.bounds(1000 / 3, 0, 1000 / 3, 200, true);
    assert.equal(
      host.geometry().width + secondHost.geometry().width,
      Math.round((2000 / 3) * scale),
      "fractional video cells share the same pixel edge",
    );
    host.bounds(20, 30, 640, 360, true);
    secondHost.bounds(680, 30, 320, 180, true);
    const secondPipe = `\\\\.\\pipe\\roundhouse-test-second-${process.pid}`;
    secondChild = spawn(
      path.resolve("resources/mpv/mpv.exe"),
      [`--wid=${secondHandle}`, `--input-ipc-server=${secondPipe}`, "--idle=yes", "--no-config", "--no-terminal"],
      { windowsHide: true, stdio: "ignore" },
    );
    secondIPC = new MpvIPC();
    await secondIPC.connect(secondPipe);
    await secondIPC.command(["loadfile", "av://lavfi:color=c=blue:size=320x180:rate=24", "replace"]);
    for (let i = 0; i < 30; i++) {
      if ((await secondIPC.command(["get_property", "width"]).catch(() => 0)) === 320) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(await secondIPC.command(["get_property", "width"]), 320);
    assert.equal(await ipc.command(["get_property", "width"]), 1920);
    await secondIPC.command(["set_property", "volume", 12]);
    assert.equal(await ipc.command(["get_property", "volume"]), 37);
    await secondIPC.command(["quit"]);
    secondIPC.close();
    secondIPC = null;
    secondHost.destroy();
    secondHost = null;
    assert.equal(host.geometry().width, fullGeometry.width);
    assert.equal(await ipc.command(["get_property", "width"]), 1920);
    console.log(
      `1080p rich ambient readback + sampling: ${rich.sampleMs.toFixed(2)}ms, ${JSON.stringify(rich).length} bytes over IPC`,
    );
    console.log(
      `PASS: native HWND embedding, GPU video under translucent clickable rails, overlay regions without video resize, resize, visibility, MPV video frame, pause, volume, mute; display scale ${process.env.ROUNDHOUSE_TEST_SCALE || "1"}`,
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (secondIPC) {
      await secondIPC.command(["quit"]).catch(() => {});
      secondIPC.close();
    }
    secondChild?.kill();
    secondHost?.destroy();
    if (ipc) {
      await ipc.command(["quit"]).catch(() => {});
      ipc.close();
    }
    child?.kill();
    host?.destroy();
    overlay?.destroy();
    window?.destroy();
    app.exit(process.exitCode || 0);
  }
});
