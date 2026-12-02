// Electron store integration without creating, showing or focusing any window.
const { app } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const profile = path.resolve(".cache", `multiview-groups-storage-${process.pid}`);
app.setPath("userData", profile);
app.whenReady().then(async () => {
  let status = 0;
  try {
    assert.equal(app.getPath("userData"), profile);
    const { MultiviewGroups } = await import(
      pathToFileURL(path.resolve("standalone/main/services/multiview-groups.mjs"))
    );
    const first = new MultiviewGroups();
    assert.deepEqual(first.list(), []);
    const payload = {
      name: "Fixture group",
      alignment: "right",
      ratio: 0.65,
      main: "twitch:main",
      channels: [
        { platform: "kick", login: "other", name: "Other", channelId: "1" },
        { platform: "twitch", login: "main", name: "Main", channelId: "2" },
      ],
    };
    const saved = first.save(payload);
    assert.equal(saved.length, 1);
    const second = new MultiviewGroups();
    assert.deepEqual(second.list(), saved, "A recreated store reads the saved group from its isolated disk profile");
    assert.throws(() => second.save({ ...payload, token: "fixture-secret" }));
    assert.deepEqual(second.list(), saved, "Invalid writes leave saved groups intact");
    const updated = second.save({ ...saved[0], name: "Renamed", main: "kick:other" });
    assert.equal(updated.length, 1);
    assert.equal(new MultiviewGroups().list()[0].main, "kick:other");
    assert.throws(() => second.save({ ...payload, id: "missing" }));
    second.remove(saved[0].id);
    assert.deepEqual(new MultiviewGroups().list(), []);
    console.log("Saved multiview groups: isolated disk persistence, validated update and deletion passed");
  } catch (error) {
    console.error(error);
    status = 1;
  } finally {
    app.exit(status);
  }
});
