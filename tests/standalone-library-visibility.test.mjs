import test from "node:test";
import assert from "node:assert/strict";
import { kickChannel } from "../standalone/main/services/kick-model.mjs";
import { reconcileLibraryCards, sectionLibraryCards } from "../standalone/renderer/src/library-cards.mjs";
import {
  EMPTY_LIBRARY_VISIBILITY,
  indexLibraryVisibility,
  updateCategoryRule,
  updateHiddenStreamer,
} from "../standalone/shared/library-visibility.mjs";
import { channelKey, groupStreamers, normalizePlatformChannel } from "../standalone/shared/platforms.mjs";

const empty = EMPTY_LIBRARY_VISIBILITY;
const channel = (platform, id, fields = {}) =>
  normalizePlatformChannel(platform, { id, login: id, isLive: true, ...fields });
const linked = (...channels) => groupStreamers(channels, [channels.map(channelKey)])[0];
const project = (streamers, visibility, platform = "all", query = "") =>
  sectionLibraryCards(reconcileLibraryCards([], streamers), query, platform, visibility);

test("a category rule matches normalized Kick, Twitch and YouTube category names", () => {
  const streamers = groupStreamers([
    kickChannel({ slug: "kick-creator", livestream: { categories: [{ name: "Fortnite" }] } }),
    normalizePlatformChannel("twitch", { id: "22", user_login: "twitch_creator", type: "live", game_name: "FORTNITE" }),
    channel("youtube", "UC0000000000000000000000", { category: "Ｆｏｒｔｎｉｔｅ" }),
  ]);
  const hidden = updateCategoryRule(empty, "  fortnite  ", "hide");
  assert.equal(project(streamers, hidden).hidden.length, 3);
  assert.equal(project(streamers, hidden).live.length, 0);
  for (const platform of ["kick", "twitch", "youtube"]) {
    const [card] = project(streamers, hidden, platform).hidden;
    assert.equal(card.streamer.preferredPlatform, platform);
    assert.match(card.hiddenReason, /^Hidden category/u);
  }

  const followed = updateCategoryRule(hidden, "Ｆｏｒｔｎｉｔｅ", "follow");
  assert.deepEqual(followed.categoryRules, [{ name: "Fortnite", mode: "follow" }]);
  assert.equal(project(streamers, followed).followed.length, 3);
  const cleared = updateCategoryRule(followed, "FORTNITE", "clear");
  assert.equal(project(streamers, cleared).live.length, 3);
  assert.equal(project(streamers, cleared).followed.length, 0);
});

test("a simulcast keeps a visible alternative and moves to Hidden when all live sources match rules", () => {
  const kick = channel("kick", "simulcast", {
    category: "Grand Theft Auto VI",
    thumbnail: "https://example.com/kick.jpg",
  });
  const twitch = channel("twitch", "21", {
    category: "StarCraft II",
    thumbnail: "https://example.com/twitch.jpg",
    title: "Twitch broadcast",
    viewer_count: 21,
  });
  const streamer = linked(kick, twitch);
  const hideKick = updateCategoryRule(empty, "grand   theft auto vi", "hide");
  const { live, hidden } = project([streamer], hideKick);
  assert.equal(hidden.length, 0);
  assert.equal(live.length, 1);
  assert.equal(live[0].streamer.id, streamer.id);
  assert.equal(live[0].streamer.name, streamer.name);
  assert.equal(live[0].streamer.preferredPlatform, "twitch");
  assert.equal(live[0].streamer.thumbnail, twitch.thumbnail);
  assert.equal(live[0].streamer.title, twitch.title);
  assert.equal(live[0].streamer.viewers, twitch.viewers);
  assert.deepEqual(live[0].streamer.libraryChannels, [twitch]);
  assert.deepEqual(live[0].streamer.channels, [kick, twitch]);
  assert.equal(project([streamer], hideKick, "kick").hidden.length, 1);
  assert.equal(project([streamer], hideKick, "twitch").live.length, 1);
  assert.equal(project([streamer], hideKick, "all", "Grand Theft Auto").live.length, 0);

  const hideBoth = updateCategoryRule(hideKick, "starcraft ii", "hide");
  const allHidden = project([streamer], hideBoth);
  assert.equal(allHidden.live.length, 0);
  assert.equal(allHidden.offline.length, 0);
  assert.equal(allHidden.hidden.length, 1);
  assert.equal(allHidden.hidden[0].key, live[0].key);
  assert.match(allHidden.hidden[0].hiddenReason, /Grand Theft Auto VI.*StarCraft II/u);
});

test("followed categories lead the live sections and supply the card's default source", () => {
  const kick = channel("kick", "linked", { category: "Fortnite" });
  const twitch = channel("twitch", "22", { category: "StarCraft II" });
  const streamer = linked(kick, twitch);
  const live = linked(channel("kick", "normal", { category: "Rob Run" }));
  const offline = linked(channel("kick", "offline", { category: "StarCraft II", isLive: false }));
  const followed = updateCategoryRule(empty, "StarCraft II", "follow");
  const sections = project([streamer, offline, live], followed);
  assert.deepEqual(Object.keys(sections), ["followed", "live", "hidden", "offline"]);
  assert.equal(sections.followed.length, 1);
  assert.deepEqual(sections.followed[0].streamer.libraryChannels, [twitch]);
  assert.equal(sections.followed[0].streamer.category, "StarCraft II");
  assert.deepEqual(
    sections.live.map(({ streamer: row }) => row.id),
    [live.id],
  );
  assert.deepEqual(
    sections.offline.map(({ streamer: row }) => row.id),
    [offline.id],
  );
  assert.equal(project([streamer], followed, "kick").followed.length, 0);
  assert.equal(project([streamer], followed, "twitch", "StarCraft").followed.length, 1);
  assert.equal(project([streamer], followed, "twitch", "Fortnite").followed.length, 0);

  const manual = project([streamer], updateHiddenStreamer(followed, streamer, true));
  assert.equal(manual.followed.length, 0);
  assert.equal(manual.hidden[0].manuallyHidden, true);
});

test("manual hides track platform identities through renames and unhide separately after splitting", () => {
  const kick = channel("kick", "linked", { name: "Same Name" });
  const twitch = channel("twitch", "22", { name: "Same Name" });
  const sameName = channel("twitch", "23", { name: "Same Name" });
  const manual = updateHiddenStreamer(empty, linked(kick, twitch), true);
  const renamedTwitch = { ...twitch, login: "renamed", name: "New Name" };
  const split = [linked(kick), linked(renamedTwitch), linked(sameName)];
  const hidden = project(split, manual);
  assert.deepEqual(hidden.hidden.map(({ streamer }) => streamer.id).sort(), [channelKey(kick), channelKey(twitch)]);
  assert.equal(hidden.live[0].streamer.id, channelKey(sameName));
  assert.ok(hidden.hidden.every((card) => card.manuallyHidden && card.hiddenReason === "Hidden streamer"));

  const offline = linked({ ...kick, isLive: false, live: false });
  const offlineSections = project([offline], manual);
  assert.equal(offlineSections.hidden.length, 0);
  assert.equal(offlineSections.offline[0].manuallyHidden, true);

  const restored = updateHiddenStreamer(manual, linked(renamedTwitch), false);
  assert.deepEqual(
    project(split, restored).hidden.map(({ streamer }) => streamer.id),
    [channelKey(kick)],
  );
  assert.equal(project(split, restored).live.length, 2);
});

test("verified creator identities carry a hidden streamer rule to a newly discovered channel", () => {
  const identity = { identityId: "01FE9DRF000009TR6M9N941CYW", identitySource: "7tv" };
  const kick = { ...channel("kick", "primary"), ...identity, identityPlatformId: "10" };
  const twitch = { ...channel("twitch", "20"), ...identity, identityPlatformId: "20" };
  const unverified = { ...channel("twitch", "23"), ...identity };
  const hidden = updateHiddenStreamer(empty, linked(kick), true);
  const rules = indexLibraryVisibility(hidden);
  assert.equal(rules.hiddenStreamer(linked(twitch)), true);
  assert.equal(rules.hiddenStreamer(linked(unverified)), false);
  const cleared = updateHiddenStreamer(hidden, linked(kick, twitch), false);
  assert.equal(project([linked(kick, twitch)], cleared).hidden.length, 0);
});

test("visibility updates reject invalid inputs and enforce category and streamer limits", () => {
  for (const value of [null, "", " \t ", "bad\0name", "x".repeat(151)])
    assert.throws(() => updateCategoryRule(empty, value, "hide"), /category name and action/u);
  assert.throws(() => updateCategoryRule(empty, "valid", "mute"), /category name and action/u);
  assert.throws(
    () => updateHiddenStreamer(empty, linked(channel("kick", "single")), 1),
    /Invalid streamer visibility/u,
  );

  let visibility = empty;
  for (let index = 0; index < 500; index++) visibility = updateCategoryRule(visibility, `Game ${index}`, "follow");
  assert.throws(() => updateCategoryRule(visibility, "Another game", "hide"), /Too many category rules/u);
  visibility = updateCategoryRule(visibility, "Game 0", "hide");
  assert.equal(indexLibraryVisibility(visibility).categoryMode("game 0"), "hide");
  visibility = updateCategoryRule(visibility, "Game 0", "clear");
  assert.doesNotThrow(() => updateCategoryRule(visibility, "Another game", "hide"));

  for (let index = 0; index < 1000; index++)
    visibility = updateHiddenStreamer(visibility, linked(channel("kick", `creator${index}`)), true);
  const extra = linked(channel("kick", "extra"));
  assert.throws(() => updateHiddenStreamer(visibility, extra, true), /Too many hidden streamers/u);
  const first = linked(channel("kick", "creator0"));
  assert.doesNotThrow(() => updateHiddenStreamer(visibility, first, true));
  assert.doesNotThrow(() => updateHiddenStreamer(updateHiddenStreamer(visibility, first, false), extra, true));
});
