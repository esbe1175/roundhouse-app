// A short Roundhouse-authored tone. No downloaded sounds or media requests.
export function createChatAlertSound() {
  let context = null;
  let disposed = false;
  return {
    unlock() {
      if (disposed) return;
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      try {
        context ||= new AudioContext();
        if (context.state === "suspended") void context.resume().catch(() => {});
      } catch {
        // Notification sound remains optional when an audio device is unavailable.
      }
    },
    play() {
      if (!context || context.state !== "running" || disposed) return false;
      try {
        const start = context.currentTime;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(880, start);
        oscillator.frequency.exponentialRampToValueAtTime(660, start + 0.14);
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.075, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.onended = () => {
          oscillator.disconnect();
          gain.disconnect();
        };
        oscillator.start(start);
        oscillator.stop(start + 0.17);
        return true;
      } catch {
        return false;
      }
    },
    dispose() {
      disposed = true;
      if (context && context.state !== "closed") void context.close().catch(() => {});
      context = null;
    },
  };
}
