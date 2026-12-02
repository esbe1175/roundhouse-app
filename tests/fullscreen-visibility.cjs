// No Playwright/CDP attachment: a debugger can keep occluded frames painting.
// Exercise the real Windows fullscreen/owned-overlay engine with synthetic MPV.
const { app, BrowserWindow, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repo = path.resolve(__dirname, "..");
const profile = fs.mkdtempSync(path.join(repo, ".cache", "fullscreen-visibility-"));
app.setPath("userData", profile);
// The negative-control window closes before the foreground case is created.
app.on("window-all-closed", () => {});
const addon = require(path.join(repo, "native/build/Release/roundhouse_host.node"));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const html = path.join(profile, "fixture.html");
const preload = path.join(profile, "preload.cjs");
fs.writeFileSync(
  preload,
  `const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("fixture", {
  regions: (rects) => ipcRenderer.send("fixture:regions", rects),
  layout: (rects) => ipcRenderer.send("fixture:layout", rects),
});`,
);
fs.writeFileSync(
  html,
  `<!doctype html><style>html,body{margin:0;background:#222;color:white}</style><script>
window.framesDrawn=0;window.regions=[];window.layoutCompleted=false;
function tick(){window.framesDrawn++;requestAnimationFrame(tick)}requestAnimationFrame(tick);
window.createOverlay=()=>{
  const child=window.open("about:blank","RoundhouseVideoOverlay","width=1000,height=700");
  window.fixtureChild=child;const doc=child.document;doc.title="Fullscreen overlay fixture";
  doc.head.innerHTML='<style>html,body{margin:0;background:transparent!important}dialog{color:white;background:#222;border:1px solid gray;width:260px}dialog::backdrop{background:rgba(0,0,0,.6)}</style>';
  doc.body.innerHTML='<dialog id="modal"><button>Done</button><p>Multiview fixture</p></dialog>';
  new MutationObserver(()=>requestAnimationFrame(()=>{
    window.regions=doc.querySelector("dialog:modal")?[{x:0,y:0,width:child.innerWidth,height:child.innerHeight}]:[];
    window.fixture.regions(window.regions);
  })).observe(doc.body,{attributes:true,subtree:true});
};
window.openModal=()=>fixtureChild.document.getElementById("modal").showModal();
window.primeModal=()=>{
  window.openModal();
  window.regions=[{x:0,y:0,width:fixtureChild.innerWidth,height:fixtureChild.innerHeight}];
  window.fixture.regions(window.regions);
};
window.closeModal=(rects)=>{
  fixtureChild.document.getElementById("modal").close();
  requestAnimationFrame(()=>{window.layoutCompleted=true;window.fixture.layout(rects)});
};
window.snapshot=()=>({hidden:document.hidden,frames:framesDrawn,regions,layoutCompleted});
</script>`,
);

async function runCase(unthrottled, MpvIPC) {
  let main, overlay;
  const hosts = [],
    processes = [],
    sockets = [];
  const updatePolicy = () => {
    const backgrounded = !main.isVisible() || main.isMinimized();
    for (const contents of [main.webContents, overlay?.webContents]) {
      if (contents && !contents.isDestroyed() && contents.getBackgroundThrottling() !== backgrounded)
        contents.setBackgroundThrottling(backgrounded);
    }
  };
  const regions = (event, rects) => {
    if (event.sender !== main.webContents) return;
    addon.overlayRegions(
      overlay.getNativeWindowHandle(),
      rects.flatMap(({ x, y, width, height }) => [x, y, width, height]),
    );
    if (rects.length) overlay.show();
    else overlay.hide();
  };
  const layout = (event, rects) => {
    if (event.sender !== main.webContents) return;
    rects.forEach((rect, index) => hosts[index].bounds(...rect, true));
  };
  ipcMain.on("fixture:regions", regions);
  ipcMain.on("fixture:layout", layout);
  try {
    main = new BrowserWindow({
      width: 1000,
      height: 700,
      frame: false,
      backgroundColor: "#222222",
      webPreferences: {
        backgroundThrottling: !unthrottled,
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    if (unthrottled)
      for (const event of [
        "show",
        "hide",
        "minimize",
        "restore",
        "move",
        "resize",
        "enter-full-screen",
        "leave-full-screen",
      ])
        main.on(event, updatePolicy);
    main.webContents.setWindowOpenHandler(({ url, frameName }) => ({
      action: url === "about:blank" && frameName === "RoundhouseVideoOverlay" ? "allow" : "deny",
      overrideBrowserWindowOptions: {
        parent: main,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        show: false,
        resizable: false,
        skipTaskbar: true,
        hasShadow: false,
        webPreferences: { backgroundThrottling: !unthrottled },
      },
    }));
    main.webContents.on("did-create-window", (child) => {
      overlay = child;
      overlay.setBounds(main.getContentBounds());
      overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      if (unthrottled) updatePolicy();
    });
    await main.loadFile(html);
    main.setFullScreen(true);
    await wait(400);
    const full = main.getContentBounds();
    for (let index = 0; index < 4; index++) {
      const host = addon.createInstance();
      hosts.push(host);
      const handle = host.create(main.getNativeWindowHandle());
      host.bounds(0, 0, full.width, full.height, index === 0);
      const pipe = `\\\\.\\pipe\\roundhouse-visibility-${process.pid}-${unthrottled}-${index}`;
      const child = spawn(
        path.join(repo, "resources/mpv/mpv.exe"),
        [
          `--wid=${handle}`,
          `--input-ipc-server=${pipe}`,
          "--idle=yes",
          "--force-window=yes",
          "--no-config",
          "--no-terminal",
          "--osc=no",
          "--input-default-bindings=no",
          "--input-vo-keyboard=no",
          "--input-cursor-passthrough=yes",
        ],
        { windowsHide: true, stdio: "ignore" },
      );
      processes.push(child);
      const socket = new MpvIPC();
      sockets.push(socket);
      await socket.connect(pipe);
      await socket.command([
        "loadfile",
        `av://lavfi:color=c=${["red", "blue", "green", "yellow"][index]}:size=640x360:rate=30`,
        "replace",
      ]);
    }
    await main.webContents.executeJavaScript("window.createOverlay()");
    await wait(400);
    const original = hosts[0].geometry();
    const snapshot = () => main.webContents.executeJavaScript("window.snapshot()");
    const start = await snapshot();
    // The negative control starts with an installed modal region. Native MPV
    // children can occlude its parent before the initial modal RAF; bootstrap
    // only that setup synchronously and retain throttling throughout the case.
    // Closing still relies on the real parent RAF and must reproduce the stall.
    await main.webContents.executeJavaScript(unthrottled ? "window.openModal()" : "window.primeModal()");
    await wait(800);
    const opened = await snapshot();
    assert.ok(opened.regions.length, "modal installs full-client input region");
    const target = [
      [full.width / 4, 0, (full.width * 3) / 4, full.height],
      ...[0, 1, 2].map((index) => [0, (full.height * index) / 3, full.width / 4, full.height / 3]),
    ];
    await main.webContents.executeJavaScript(`window.closeModal(${JSON.stringify(target)})`);
    await wait(500);
    const closed = await snapshot();
    if (!unthrottled && opened.hidden) {
      assert.equal(closed.frames, opened.frames, "negative control reproduces suspended parent RAF");
      assert.equal(closed.layoutCompleted, false, "stalled RAF leaves native layout unchanged");
      assert.equal(hosts[0].geometry().width, original.width, "negative control leaves stale fullscreen video");
      assert.equal(closed.regions.length, 1, "stalled modal close retains full-window input interception");
      assert.equal(addon.geometry(10, 10, overlay.getNativeWindowHandle()).contains, true);
      console.log(
        "PASS: negative control reproduces fullscreen parent occlusion, stale MPV bounds and blocked modal close",
      );
    } else if (!unthrottled) {
      console.log(
        "NOTE: native occlusion was inactive on this desktop; foreground case still verifies compositor behavior",
      );
    } else {
      assert.equal(opened.hidden, false, "foreground native fullscreen must keep parent page visible");
      assert.ok(opened.frames > start.frames + 2 && closed.frames > opened.frames + 2, "parent RAF remains active");
      assert.equal(closed.layoutCompleted, true);
      assert.deepEqual(closed.regions, [], "closing modal clears whole-window input interception");
      assert.equal(addon.geometry(10, 10, overlay.getNativeWindowHandle()).contains, false);
      assert.ok(Math.abs(hosts[0].geometry().width - Math.round(original.width * 0.75)) <= 1);
      for (const host of hosts.slice(1))
        assert.ok(Math.abs(host.geometry().width - Math.round(original.width * 0.25)) <= 1);
      await main.webContents.executeJavaScript("window.openModal()");
      await wait(200);
      main.minimize();
      await wait(350);
      assert.equal(main.webContents.getBackgroundThrottling(), true);
      assert.equal(overlay.webContents.getBackgroundThrottling(), true);
      main.restore();
      await wait(500);
      assert.equal(main.webContents.getBackgroundThrottling(), false);
      assert.equal(overlay.webContents.getBackgroundThrottling(), false);
      assert.equal((await snapshot()).hidden, false, "restoring an open fullscreen modal keeps native players visible");
      await main.webContents.executeJavaScript(`window.closeModal(${JSON.stringify(target)})`);
      await wait(300);
      assert.deepEqual((await snapshot()).regions, []);
      console.log(
        "PASS: no-debugger fullscreen 1→4 MPV layout, modal input release and minimize/restore foreground policy",
      );
    }
  } finally {
    ipcMain.removeListener("fixture:regions", regions);
    ipcMain.removeListener("fixture:layout", layout);
    await Promise.all(
      sockets.map(async (socket) => {
        await socket.command(["quit"]).catch(() => {});
        socket.close();
      }),
    );
    processes.forEach((child) => child.kill());
    hosts.forEach((host) => host.destroy());
    overlay?.destroy();
    main?.destroy();
  }
}

app.whenReady().then(async () => {
  try {
    const { MpvIPC } = await import(pathToFileURL(path.join(repo, "standalone/main/player/mpv-ipc.mjs")).href);
    await runCase(false, MpvIPC);
    await runCase(true, MpvIPC);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
