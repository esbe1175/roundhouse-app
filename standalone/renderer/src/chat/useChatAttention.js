import { useEffect, useRef } from "react";
import { classifyChatAttention } from "../../../shared/chat-attention.mjs";
import { createChatAlertSound } from "./chat-alert-sound";

export default function useChatAttention(readers, accounts, settings) {
  const latest = useRef(null);
  latest.current = { readers, accounts, settings };
  const audio = useRef(null);
  const seen = useRef(new WeakMap());
  const lastSound = useRef(-Infinity);
  const enabled = settings.mentionSound === true || settings.replySound === true;
  useEffect(() => {
    const sound = createChatAlertSound();
    audio.current = sound;
    const unlock = () => {
      const preferences = latest.current.settings;
      if (preferences.mentionSound || preferences.replySound) sound.unlock();
    };
    const overlayActivity = (event) => {
      if (["pointerdown", "keydown"].includes(event.detail?.type)) unlock();
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    window.addEventListener("roundhouse:overlay-activity", overlayActivity);
    return () => {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      window.removeEventListener("roundhouse:overlay-activity", overlayActivity);
      sound.dispose();
      if (audio.current === sound) audio.current = null;
    };
  }, []);
  useEffect(() => {
    if (enabled) audio.current?.unlock();
  }, [enabled]);
  useEffect(() => {
    const release = readers.map((reader) => {
      let delivered = seen.current.get(reader);
      if (!delivered) {
        delivered = new Set();
        seen.current.set(reader, delivered);
      }
      return reader.subscribeMessages?.((message) => {
        if (!latest.current.readers.includes(reader)) return;
        if (delivered.has(message.key)) return;
        delivered.add(message.key);
        if (delivered.size > 2400) delivered.delete(delivered.values().next().value);
        const { accounts: currentAccounts, settings: preferences } = latest.current;
        if (!preferences.mentionSound && !preferences.replySound) return;
        const account = currentAccounts.find((item) => item.platform === message.platform);
        const attention = classifyChatAttention(message, account);
        if (!(attention.mention && preferences.mentionSound) && !(attention.reply && preferences.replySound)) return;
        // One tone per burst, even when both sources mention you simultaneously.
        const now = performance.now();
        if (now - lastSound.current >= 2000 && audio.current?.play()) lastSound.current = now;
      });
    });
    return () => release.forEach((unsubscribe) => unsubscribe?.());
  }, [readers]);
}
