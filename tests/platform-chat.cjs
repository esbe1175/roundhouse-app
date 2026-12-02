const { expect } = require("@playwright/test");
const assert = require("node:assert/strict");

// Runs inside standalone-desktop.cjs after authenticated account fixtures are
// installed. Every send below is intercepted in main before any network call.
module.exports = async ({ app, page, overlayPage, errors }) => {
  await app.evaluate(() => {
    global.platformChatFixtureFetch = global.fetch;
    global.platformChatFixtureWrites = [];
    global.platformChatFixtureMode = "reject";
    global.fetch = async (input, options = {}) => {
      const url = new URL(input);
      if (
        url.origin === "https://api.twitch.tv" &&
        url.pathname === "/helix/chat/messages" &&
        options.method === "POST"
      ) {
        global.platformChatFixtureWrites.push(JSON.parse(options.body));
        if (global.platformChatFixtureMode === "pending")
          await new Promise((resolve) => {
            global.platformChatFixtureRelease = resolve;
          });
        const sent = global.platformChatFixtureMode !== "reject";
        return new Response(
          JSON.stringify({
            data: [
              {
                is_sent: sent,
                message_id: sent ? "fixture-sent" : "",
                drop_reason: sent ? null : { message: "Fixture followers-only restriction" },
              },
            ],
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      return global.platformChatFixtureFetch(input, options);
    };
  });
  try {
    // Exercise the real renderer/parser with native emotes and a zero-width
    // 7TV overlay, not a substitute DOM or a screenshot-only assertion.
    const staffRow = page.locator('[data-message-id="standalone-twitch-staff"]');
    const hostRow = page.locator('[data-message-id="standalone-twitch-host"]');
    const modRow = page.locator('[data-message-id="standalone-kick-mod"]');
    await expect(staffRow.locator(".stream-chat-role.staff")).toHaveText("Staff");
    await expect(hostRow.locator(".stream-chat-role.broadcaster")).toHaveAttribute("aria-label", "Broadcaster");
    await expect(hostRow.locator(".stream-chat-role.broadcaster svg")).toHaveAttribute("data-icon", "user-crown");
    await expect(hostRow.locator(".stream-chat-role.broadcaster svg")).toHaveAttribute("data-icon-source", "iconoir");
    await expect(modRow.locator(".stream-chat-role.moderator")).toHaveAttribute("aria-label", "Moderator");
    await expect(modRow.locator(".stream-chat-role.moderator svg")).toHaveAttribute("data-icon", "tower");
    await expect(modRow.locator(".stream-chat-role.moderator svg")).toHaveAttribute("data-icon-source", "iconoir");
    await expect(staffRow.locator(".stream-chat-platform.twitch svg")).toHaveCount(1);
    await expect(modRow.locator(".stream-chat-platform.kick svg")).toHaveCount(1);
    await expect(page.locator(".stream-chat-avatar, .stream-chat-byline")).toHaveCount(0);
    await expect(staffRow.locator(".stream-chat-emote-stack > img")).toHaveAttribute(
      "src",
      /\/25\/default\/dark\/2\.0$/,
    );
    await expect(staffRow.locator(".stream-chat-emote-overlay img")).toHaveAttribute(
      "src",
      "https://cdn.7tv.app/emote/fixtureoverlay/2x.webp",
    );
    await expect(modRow.locator(".stream-chat-emote-stack > img")).toHaveAttribute(
      "src",
      "https://files.kick.com/emotes/123/fullsize",
    );
    const twitchPin = page.getByRole("region", { name: "Twitch pin", exact: true });
    const kickPin = page.getByRole("region", { name: "Kick pin", exact: true });
    await expect(twitchPin.locator(".rh-pin-source .twitch svg")).toHaveCount(1);
    await expect(kickPin.locator(".rh-pin-source .kick svg")).toHaveCount(1);
    await expect(twitchPin.locator(".rh-pin-source > svg")).toHaveAttribute("data-icon", "pin");
    await expect(
      twitchPin.getByRole("button", { name: "Mute Twitch pins in this chat", exact: true }).locator("svg"),
    ).toHaveAttribute("data-icon", "bell-off");
    await expect(twitchPin.locator(".stream-chat-emote-stack > img")).toHaveAttribute(
      "src",
      /\/25\/default\/dark\/2\.0$/,
    );
    await expect(kickPin.locator(".stream-chat-emote-stack > img")).toHaveAttribute(
      "src",
      "https://files.kick.com/emotes/123/fullsize",
    );
    await twitchPin.getByRole("link", { name: "https://example.com/twitch-pin", exact: true }).click();
    assert.equal(await app.evaluate(() => global.standaloneFixtureOpened.at(-1)), "https://example.com/twitch-pin");
    await twitchPin.getByRole("button", { name: "Mute Twitch pins in this chat", exact: true }).click();
    await expect(twitchPin).toHaveAttribute("data-muted", "true");
    await expect(twitchPin.getByRole("link")).toHaveCount(0);
    await expect(kickPin).toHaveAttribute("data-muted", "false");
    await twitchPin.getByRole("button", { name: "Unmute Twitch pins in this chat", exact: true }).click();
    await expect(twitchPin).toHaveAttribute("data-muted", "false");
    const previous = await page.evaluate(() => window.roundhouse.settings());
    assert.equal(await page.getByRole("button", { name: "Settings", exact: true }).count(), 1);
    await expect(page.getByRole("button", { name: "Open settings", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const preferences = overlayPage.getByRole("dialog", { name: "Settings", exact: true });
    await preferences.getByRole("tab", { name: "Chat", exact: true }).click();
    await expect(preferences.getByRole("checkbox", { name: /Alternating chat rows/ })).toBeVisible();
    for (const name of [
      "Emotes",
      "7TV emotes",
      "Role badges",
      "Platform icons",
      "Username colors",
      "Clickable links",
      "Show pins by default",
    ])
      await expect(preferences.getByRole("checkbox", { name, exact: true })).toBeVisible();
    await preferences.getByRole("button", { name: "Close settings", exact: true }).click();
    await page.evaluate(() => window.roundhouse.saveSettings({ timestamps: true, alternatingRows: true }));
    await expect(page.locator(".stream-chat")).toHaveClass(/is-striped/);
    await expect(staffRow.locator("time")).toBeVisible();
    const measurements = await staffRow.evaluate((row) => {
      const text = row.querySelector(".stream-chat-text");
      const textBox = (node) => {
        const range = document.createRange();
        if (node.nodeType !== Node.TEXT_NODE) node = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
        const start = Math.max(0, node.textContent.search(/\S/));
        range.setStart(node, start);
        range.setEnd(node, Math.min(node.textContent.length, start + 1));
        const box = range.getClientRects()[0];
        return { top: box.top, bottom: box.bottom };
      };
      const nameText = textBox(row.querySelector(".stream-chat-name"));
      const textNodes = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
      const messageNode = textNodes.nextNode();
      const messageText = textBox(messageNode);
      const rowBounds = row.getBoundingClientRect();
      const emoteBounds = [...row.querySelectorAll(".stream-chat-emote-stack img")].map((image) => {
        const box = image.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom };
      });
      const allText = document.createRange();
      allText.selectNodeContents(text);
      const textRects = [...allText.getClientRects()].filter((box) => box.width > 0);
      return {
        height: row.getBoundingClientRect().height,
        whitespace: getComputedStyle(text).whiteSpace,
        ellipsis: getComputedStyle(text).textOverflow,
        textContained: textRects.every(
          (box) =>
            box.left >= rowBounds.left - 1 &&
            box.right <= rowBounds.right + 1 &&
            box.top >= rowBounds.top &&
            box.bottom <= rowBounds.bottom,
        ),
        tooltip: text.title,
        emoteHeight: row.querySelector(".stream-chat-emote-stack > img").getBoundingClientRect().height,
        overlayCount: row.querySelectorAll(".stream-chat-emote-overlay").length,
        contentLeft: row.querySelector(".stream-chat-line").getBoundingClientRect().left,
        timestampRight: row.querySelector("time").getBoundingClientRect().right,
        guideHeight: row.querySelector(".stream-chat-continuation-guide").getBoundingClientRect().height,
        nameText,
        messageText,
        imagesWithinRow: emoteBounds.every((box) => box.top >= rowBounds.top && box.bottom <= rowBounds.bottom),
      };
    });
    assert.ok(measurements.height > 28, JSON.stringify(measurements));
    assert.equal(measurements.whitespace, "pre-wrap");
    assert.equal(measurements.ellipsis, "clip");
    assert.equal(measurements.textContained, true);
    assert.equal(measurements.tooltip, `Kappa Overlay ${"A long fixture message stays on one line. ".repeat(12)}`);
    assert.equal(measurements.emoteHeight, 22);
    assert.equal(measurements.overlayCount, 1);
    assert.ok(measurements.contentLeft > measurements.timestampRight, JSON.stringify(measurements));
    assert.ok(measurements.guideHeight > 0, JSON.stringify(measurements));
    assert.ok(Math.abs(measurements.nameText.top - measurements.messageText.top) <= 1, JSON.stringify(measurements));
    assert.ok(
      Math.abs(measurements.nameText.bottom - measurements.messageText.bottom) <= 1,
      JSON.stringify(measurements),
    );
    assert.equal(measurements.imagesWithinRow, true);
    const nameRow = page.locator('[data-message-id="standalone-twitch-longname"]');
    await expect(nameRow.locator(".stream-chat-name")).toHaveText("TwitchUsernameThatMustRemainCompletelyVisible");
    await expect(nameRow.locator(".stream-chat-text")).toHaveText("Long-name fixture message");
    const fullName = await nameRow.evaluate((row) => {
      const name = row.querySelector(".stream-chat-name");
      const bounds = row.getBoundingClientRect();
      const rects = [name, row.querySelector(".stream-chat-text")].flatMap((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return [...range.getClientRects()].filter((rect) => rect.width > 0);
      });
      return {
        overflow: getComputedStyle(name).overflow,
        ellipsis: getComputedStyle(name).textOverflow,
        fits: rects.every(
          (rect) =>
            rect.left >= bounds.left - 1 &&
            rect.right <= bounds.right + 1 &&
            rect.top >= bounds.top &&
            rect.bottom <= bounds.bottom,
        ),
        height: bounds.height,
        lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
      };
    });
    assert.equal(fullName.ellipsis, "clip");
    assert.equal(fullName.overflow, "visible");
    assert.equal(fullName.fits, true);
    // A name can fit on one line while the message wraps onto the next.
    // Measure both text ranges, rather than requiring a split username.
    assert.ok(fullName.height > 28 && fullName.lines > 1, JSON.stringify(fullName));
    const colors = await page
      .locator(".stream-chat-message")
      .evaluateAll((rows) =>
        Object.fromEntries(rows.map((row) => [row.dataset.rowTone, getComputedStyle(row).backgroundColor])),
      );
    assert.notEqual(colors[0], colors[1]);
    const messageGeometry = () =>
      staffRow.evaluate((row) => {
        const line = row.querySelector(".stream-chat-line");
        const range = document.createRange();
        range.selectNodeContents(line);
        return {
          height: row.getBoundingClientRect().height,
          rightPadding: getComputedStyle(line).paddingRight,
          textRects: [...range.getClientRects()].map((rect) => [rect.left, rect.top, rect.width, rect.height]),
        };
      });
    await page.mouse.move(0, 0);
    await page.getByLabel("Twitch chat message").focus();
    await expect(staffRow.locator(".stream-chat-row-actions")).toHaveCSS("opacity", "0");
    const idleGeometry = await messageGeometry();
    assert.equal(idleGeometry.rightPadding, "0px", "chat actions must never reserve text width");
    await staffRow.hover();
    await expect(staffRow.locator(".stream-chat-row-actions")).toHaveCSS("opacity", "1");
    assert.deepEqual(await messageGeometry(), idleGeometry, "hover actions must not reflow message text");
    await staffRow.getByRole("button", { name: "Copy message from TwitchStaff", exact: true }).focus();
    await expect(
      staffRow.getByRole("button", { name: "Copy message from TwitchStaff", exact: true }).locator("svg"),
    ).toHaveAttribute("data-icon", "copy");
    await expect(
      staffRow.getByRole("button", { name: "Reply to TwitchStaff", exact: true }).locator("svg"),
    ).toHaveAttribute("data-icon", "reply");
    await expect(staffRow.locator(".stream-chat-row-actions")).toHaveCSS("opacity", "1");
    assert.deepEqual(await messageGeometry(), idleGeometry, "keyboard actions must not reflow message text");
    // A real image decode failure uses readable text on the same baseline,
    // without overflowing the zero-line-height emote stack.
    const failedImage = "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0?fixture-failure=1";
    await page.route(failedImage, (route) => route.fulfill({ status: 404, body: "" }));
    await staffRow
      .locator(".stream-chat-emote-stack > img")
      .evaluate((image, source) => (image.src = source), failedImage);
    await expect(staffRow.locator(".stream-chat-emote-fallback")).toHaveText("Kappa");
    await expect(staffRow.locator(".stream-chat-emote-overlay")).not.toBeVisible();
    const fallback = await staffRow.evaluate((row) => {
      const box = (element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const rect = range.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      };
      const bounds = row.getBoundingClientRect();
      return {
        name: box(row.querySelector(".stream-chat-name")),
        text: box(row.querySelector(".stream-chat-emote-fallback")),
        top: bounds.top,
        bottom: bounds.bottom,
        height: bounds.height,
      };
    });
    assert.ok(fallback.height > 28);
    assert.ok(Math.abs(fallback.text.top - fallback.name.top) <= 1, JSON.stringify(fallback));
    assert.ok(fallback.text.top >= fallback.top && fallback.text.bottom <= fallback.bottom, JSON.stringify(fallback));
    await page.unroute(failedImage);
    await page.evaluate(
      (saved) =>
        window.roundhouse.saveSettings({ timestamps: !!saved.timestamps, alternatingRows: !!saved.alternatingRows }),
      previous,
    );
    await expect(page.locator(".stream-chat")).not.toHaveClass(/is-striped/);
    await page.evaluate(() =>
      window.roundhouse.saveSettings({
        sevenTVEmotes: false,
        platformIcons: false,
        roleBadges: false,
        usernameColors: false,
        chatLinks: false,
        pins: false,
      }),
    );
    await expect(staffRow.locator(".stream-chat-emote-overlay")).toHaveCount(0);
    await expect(staffRow.locator(".stream-chat-platform")).toHaveCount(0);
    await expect(modRow.locator(".stream-chat-role")).toHaveCount(0);
    await expect(staffRow.locator(".stream-chat-name")).not.toHaveAttribute("style", /color/);
    await expect(page.locator(".rh-pin-notice")).toHaveCount(0);
    await page.evaluate(() =>
      window.roundhouse.saveSettings({
        sevenTVEmotes: true,
        platformIcons: true,
        roleBadges: true,
        usernameColors: true,
        chatLinks: true,
        pins: true,
      }),
    );
    await expect(page.getByRole("region", { name: "Twitch pin", exact: true })).toBeVisible();
    await expect(modRow.locator(".stream-chat-role.moderator svg")).toHaveCount(1);

    const input = page.getByLabel("Twitch chat message");
    const sendTarget = page.getByRole("combobox", { name: "Send chat to", exact: true });
    const selectTarget = async (platform) => {
      await sendTarget.click();
      await page
        .getByRole("listbox", { name: "Send chat to", exact: true })
        .getByRole("option", { name: platform, exact: true })
        .click();
    };
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    // Generated hint text is visual only. Backward selection keeps extending
    // through hint dismissal and retains its direction when an edit is undone.
    await input.fill(":FixtureS");
    await expect(input).toHaveAttribute("data-ghost", "mile:");
    assert.equal(await input.evaluate((editor) => getComputedStyle(editor, "::after").content), '"mile:"');
    await input.press("End");
    await input.press("Shift+ArrowLeft");
    await input.press("Shift+ArrowLeft");
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe("eS");
    const selectionIsBackward = () =>
      page.evaluate(() => {
        const selection = window.getSelection();
        return selection.anchorNode === selection.focusNode && selection.anchorOffset > selection.focusOffset;
      });
    assert.equal(await selectionIsBackward(), true);
    await expect(input).not.toHaveAttribute("data-ghost");
    await input.press("x");
    await input.press("Control+z");
    await expect(input).toHaveAttribute("data-draft", ":FixtureS");
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe("eS");
    assert.equal(await selectionIsBackward(), true);

    // Orphan 7TV overlays occupy normal image width; stacked overlays share
    // the base's right edge, while their wire separator remains in the draft.
    await input.fill(":Overlay: ");
    await expect(input.locator(".stream-chat-draft-emote img")).toHaveCount(1);
    await expect(input.locator(".is-overlay")).toHaveCount(0);
    const orphan = await input.evaluate((editor) => {
      const image = editor.querySelector("img").getBoundingClientRect();
      const bounds = editor.getBoundingClientRect();
      return { left: image.left, editorLeft: bounds.left, width: image.width };
    });
    assert.ok(orphan.width > 0 && orphan.left >= orphan.editorLeft, JSON.stringify(orphan));
    await input.fill(":FixtureSmile: :Overlay: ");
    await expect(input.locator(".is-overlay")).toHaveCount(1);
    await expect(input).toHaveAttribute("data-draft", ":FixtureSmile: :Overlay: ");
    const stacked = await input.evaluate((editor) => {
      const [base, overlay] = editor.querySelectorAll("img");
      return {
        baseRight: base.getBoundingClientRect().right,
        overlayRight: overlay.getBoundingClientRect().right,
        gapWidth: editor.querySelector(".stream-chat-draft-gap").getBoundingClientRect().width,
        gapText: editor.querySelector(".stream-chat-draft-gap").textContent,
      };
    });
    assert.ok(Math.abs(stacked.baseRight - stacked.overlayRight) <= 1, JSON.stringify(stacked));
    assert.equal(stacked.gapWidth, 0);
    assert.equal(stacked.gapText, " ");
    await input.fill("");
    assert.equal(await sendTarget.evaluate((trigger) => !!trigger.closest(".stream-chat-editor")), true);
    await expect(sendTarget.locator(".mv-platform-logo.is-monochrome svg")).toHaveCount(1);
    await sendTarget.click();
    const destinations = page.getByRole("listbox", { name: "Send chat to", exact: true });
    await expect(destinations.getByRole("option")).toHaveCount(3);
    await expect(destinations.locator(".mv-platform-logo.is-monochrome svg")).toHaveCount(3);
    await expect(destinations.getByRole("option", { name: "YouTube", exact: true })).toBeEnabled();
    await expect(destinations.getByRole("option", { name: "YouTube", exact: true })).toHaveAttribute(
      "data-inactive",
      "true",
    );
    await expect(destinations.getByRole("option", { name: "YouTube", exact: true })).toHaveAttribute(
      "title",
      "YouTube chat is unavailable",
    );
    await sendTarget.press("Escape");
    await input.fill("Draft with no completion");
    await input.evaluate((editor) => editor.ownerDocument.getSelection().collapse(editor.firstChild, "Draft ".length));
    const caretOffset = () => input.evaluate((editor) => editor.ownerDocument.getSelection().focusOffset);
    await input.press("Tab");
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("data-draft", "Draft with no completion");
    assert.equal(await caretOffset(), "Draft ".length);
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    await input.press("Shift+Tab");
    await expect(sendTarget).toBeFocused();
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    await selectTarget("Kick");
    await expect(sendTarget).toHaveAttribute("data-value", "kick");
    assert.deepEqual(await page.evaluate(() => window.roundhouse.kickChatParticipants("dual_kick")), [
      { login: "fixturequiet", name: "Fixture Quiet" },
    ]);
    await selectTarget("Twitch");
    await expect(input).toHaveAttribute("data-draft", "Draft with no completion");
    await expect(input).toBeFocused();
    await input.fill("");
    await input.press("Escape");
    await input.press("Tab");
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("data-draft", "");
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    await sendTarget.focus();
    await sendTarget.press("Enter");
    await expect(page.getByRole("listbox", { name: "Send chat to" })).toBeVisible();
    await sendTarget.press("Home");
    const selectedDuringScroll = await sendTarget.getAttribute("aria-activedescendant");
    // Native-window activation can blur a trigger without a relatedTarget.
    // Live content and programmatic focus must not be treated as outside clicks.
    await sendTarget.evaluate((trigger) => trigger.blur());
    await expect(sendTarget).toHaveAttribute("aria-expanded", "true");
    await input.focus();
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(sendTarget).toHaveAttribute("aria-expanded", "true");
    await page.locator('.stream-chat-timeline [data-virtuoso-scroller="true"]').evaluate((scroller) => {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await expect(sendTarget).toHaveAttribute("aria-expanded", "true");
    await expect(sendTarget).toHaveAttribute("aria-activedescendant", selectedDuringScroll);
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    await sendTarget.focus();
    await sendTarget.press("Enter");
    await expect(sendTarget).toHaveAttribute("data-value", "kick");
    await selectTarget("Twitch");
    await sendTarget.click();
    await input.click();
    await expect(sendTarget).toHaveAttribute("aria-expanded", "false");
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    await sendTarget.click();
    await page.evaluate(() => window.dispatchEvent(new Event("roundhouse:video-pointerdown")));
    await expect(sendTarget).toHaveAttribute("aria-expanded", "false");
    await sendTarget.click();
    await sendTarget.press("Tab");
    await expect(sendTarget).toHaveAttribute("aria-expanded", "false");
    await expect(input).toBeFocused();
    await page.locator('.stream-chat-timeline [data-virtuoso-scroller="true"]').evaluate((scroller) => {
      scroller.scrollTop = scroller.scrollHeight;
    });
    await input.fill("Fixture draft survives rejection");
    await input.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Fixture followers-only restriction" })).toBeVisible();
    await expect(input).toHaveAttribute("data-draft", "Fixture draft survives rejection");
    await selectTarget("Kick");
    await expect(page.getByRole("button", { name: "Link Kick to chat" })).toBeVisible();
    await selectTarget("Twitch");
    await expect(input).toHaveAttribute("data-draft", "Fixture draft survives rejection");
    await app.evaluate(() => {
      global.platformChatFixtureMode = "accept";
    });
    await input.press("Enter");
    await expect(input).toHaveAttribute("data-draft", "");
    assert.deepEqual(
      await app.evaluate(() =>
        global.platformChatFixtureWrites.map((write) => ({
          broadcaster_id: write.broadcaster_id,
          sender_id: write.sender_id,
          message: write.message,
        })),
      ),
      [
        { broadcaster_id: "201", sender_id: "101", message: "Fixture draft survives rejection" },
        { broadcaster_id: "201", sender_id: "101", message: "Fixture draft survives rejection" },
      ],
    );
    await expect(page.getByRole("alert").filter({ hasText: "Fixture followers-only restriction" })).toHaveCount(0);

    // A pending write stays guarded while the user switches destinations. Its
    // eventual success clears only the Twitch draft, even while it is hidden.
    await app.evaluate(() => {
      global.platformChatFixtureMode = "pending";
    });
    await input.fill("Fixture pending message");
    await input.press("Enter");
    await expect(input).toBeEnabled();
    await expect(input).toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("button", { name: "Send Twitch message", exact: true })).toBeDisabled();
    await selectTarget("Kick");
    await selectTarget("Twitch");
    await expect(input).toHaveAttribute("data-draft", "Fixture pending message");
    await input.fill("Fixture next draft while sending");
    await input.press("Enter");
    assert.equal(await app.evaluate(() => global.platformChatFixtureWrites.length), 3);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const pendingSettings = overlayPage.getByRole("dialog", { name: "Settings", exact: true });
    await expect(pendingSettings).toBeVisible();
    await app.evaluate(() => {
      global.platformChatFixtureMode = "accept";
      global.platformChatFixtureRelease();
    });
    await expect(input).toHaveAttribute("data-draft", "Fixture next draft while sending");
    await expect(input).toBeEnabled();
    await expect(input).toHaveAttribute("aria-busy", "false");
    await expect(pendingSettings).toBeVisible();
    await expect(input).not.toBeFocused();
    await pendingSettings.getByRole("button", { name: "Close settings", exact: true }).click();
    await input.fill("");
    assert.equal(await app.evaluate(() => global.platformChatFixtureWrites.length), 3);

    await page.getByRole("button", { name: "Choose Twitch emote" }).click();
    await page.getByLabel("Search Twitch emotes").fill("FixtureSmile");
    await page.getByRole("button", { name: "Insert FixtureSmile", exact: true }).click();
    await expect(input).toHaveAttribute("data-draft", "FixtureSmile ");
    await input.fill("FixtureS");
    await input.press("Tab");
    await expect(input).toHaveAttribute("data-draft", "FixtureSmile ");
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    await input.fill(":FixtureS");
    const suggestions = page.getByRole("listbox", { name: "Emote suggestions", exact: true });
    await expect(suggestions).toBeVisible();
    await expect(suggestions.getByRole("option")).toHaveCount(2);
    await expect(suggestions.getByRole("option", { name: "FixtureSmile", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(input).toHaveAttribute("data-ghost", "mile:");
    assert.equal(await input.evaluate((editor) => getComputedStyle(editor, "::after").content), '"mile:"');
    await input.press("ArrowUp");
    await expect(input).toHaveAttribute("data-draft", ":FixtureS");
    await input.press("ArrowDown");
    await input.press("ArrowDown");
    await expect(suggestions.getByRole("option", { name: "FixtureSmileWide", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(input).toHaveAttribute("data-ghost", "mileWide:");
    assert.equal(await input.evaluate((editor) => getComputedStyle(editor, "::after").content), '"mileWide:"');
    await input.press("Tab");
    await expect(input).toHaveAttribute("data-draft", ":FixtureSmileWide: ");
    await expect(input.locator(".stream-chat-draft-emote img")).toHaveCount(1);
    await expect(input.locator(".stream-chat-draft-emote img")).toHaveAttribute("alt", "FixtureSmileWide");
    await expect
      .poll(() =>
        input.locator(".stream-chat-draft-emote img").evaluate((image) => image.complete && image.naturalWidth > 0),
      )
      .toBe(true);
    await input.press("Backspace");
    await input.press("Backspace");
    await expect(input).toHaveAttribute("data-draft", "");
    await expect(input.locator(".stream-chat-draft-emote img")).toHaveCount(0);
    await input.fill(":FixtureSmileWide:");
    await input.press("ArrowLeft");
    await expect(input.locator(".stream-chat-draft-emote img")).toHaveCount(1);
    await expect(suggestions).toHaveCount(0);
    await expect(sendTarget).toHaveAttribute("data-value", "twitch");
    await input.fill(":NoSuchFixtureEmote: :FixtureSmile:");
    await expect(page.locator(".stream-chat-invalid-emote")).toHaveText(":NoSuchFixtureEmote:");
    await expect(page.locator(".stream-chat-invalid-emote")).toHaveCSS("color", "rgb(233, 137, 150)");
    await input.fill(":FixtureSmile:");
    await page.getByRole("button", { name: "Send Twitch message", exact: true }).click();
    await expect(input).toHaveAttribute("data-draft", "");
    await expect(input).toBeFocused();
    assert.equal(await app.evaluate(() => global.platformChatFixtureWrites.at(-1).message), "FixtureSmile");
    await input.press("ArrowUp");
    await expect(input).toHaveAttribute("data-draft", ":FixtureSmile:");
    await input.press("ArrowDown");
    await expect(input).toHaveAttribute("data-draft", "");
    await input.fill("Unsent next draft");
    await input.press("ArrowUp");
    await expect(input).toHaveAttribute("data-draft", ":FixtureSmile:");
    await input.press("ArrowDown");
    await expect(input).toHaveAttribute("data-draft", "Unsent next draft");
    // Hold only this renderer's next animation frames for a few input actions.
    // A delayed history caret callback must never overwrite newer typing.
    await input.fill("");
    await page.evaluate(() => {
      const request = window.requestAnimationFrame;
      const cancel = window.cancelAnimationFrame;
      const frames = new Map();
      let sequence = 0;
      window.requestAnimationFrame = (callback) => {
        const id = --sequence;
        frames.set(id, callback);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        if (!frames.delete(id)) cancel.call(window, id);
      };
      window.standaloneFixtureReleaseHistoryFrames = () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        delete window.standaloneFixtureReleaseHistoryFrames;
        for (const callback of frames.values()) callback(performance.now());
        frames.clear();
      };
    });
    try {
      await input.press("ArrowUp");
      await expect(input).toHaveAttribute("data-draft", ":FixtureSmile:");
      await input.press("ArrowDown");
      await expect(input).toHaveAttribute("data-draft", "");
      await input.fill(":NoSuchFixture");
      await page.evaluate(() => window.standaloneFixtureReleaseHistoryFrames());
      assert.equal(
        await input.evaluate((editor) => {
          const selection = window.getSelection();
          const prefix = document.createRange();
          prefix.selectNodeContents(editor);
          prefix.setEnd(selection.focusNode, selection.focusOffset);
          return prefix.toString().length;
        }),
        14,
        "stale history frames must not move the caret in a newer emote draft",
      );
      await input.press("ArrowUp");
      await expect(input).toHaveAttribute("data-draft", ":NoSuchFixture");
    } finally {
      await page.evaluate(() => window.standaloneFixtureReleaseHistoryFrames?.());
    }
    await input.fill("Composition draft");
    await input.evaluate((node) => node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await input.press("ArrowUp");
    await expect(input).toHaveAttribute("data-draft", "Composition draft");
    await input.evaluate((node) => node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
    await input.fill("hello :FixtureS: world");
    await input.evaluate((node) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let text,
        offset = 15;
      while ((text = walker.nextNode())) {
        if (offset <= text.textContent.length) break;
        offset -= text.textContent.length;
      }
      const range = document.createRange();
      range.setStart(text, offset);
      range.collapse(true);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await input.press("Tab");
    await expect(input).toHaveAttribute("data-draft", "hello :FixtureSmile: world");
    await input.fill(":FixtureS");
    await input.press("Escape");
    await expect(suggestions).toHaveCount(0);
    await input.press("Tab");
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("data-draft", ":FixtureS");
    await expect(suggestions).toHaveCount(0);
    await input.fill("");
    assert.deepEqual(errors, []);
    console.log(
      "PASS: wrapping chat layout, platform icons, native and 7TV emotes, chat Tab focus and reverse navigation, shared emote and mention completion, preserved drafts, focus restoration, message recall, and main-only fixture sends.",
    );
  } finally {
    await app.evaluate(() => {
      global.fetch = global.platformChatFixtureFetch;
      delete global.platformChatFixtureFetch;
    });
  }
};
