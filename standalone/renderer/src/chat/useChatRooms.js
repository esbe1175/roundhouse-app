import { useMemo, useSyncExternalStore } from "react";
import { chatReader } from "./readers";

export default function useChatRooms(api, channels) {
  const identity = channels.map((channel) => `${channel.platform}:${channel.login}`).join("|");
  const store = useMemo(() => {
    const readers = channels.map((channel) => chatReader(api, channel)).filter(Boolean);
    let snapshots = [],
      combined = [];
    return {
      readers,
      snapshot: () => {
        const next = readers.map((reader) => reader.snapshot());
        if (next.length !== snapshots.length || next.some((value, index) => value !== snapshots[index])) {
          snapshots = next;
          combined = next;
        }
        return combined;
      },
      subscribe: (callback) => {
        const release = readers.map((reader) => reader.subscribe(callback));
        return () => release.forEach((unsubscribe) => unsubscribe());
      },
    };
  }, [api, identity]);
  return {
    rooms: useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot),
    readers: store.readers,
    identity,
  };
}
