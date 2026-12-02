import { contextBridge, ipcRenderer } from "electron";

const operation = async (name, ...args) => {
  const response = await ipcRenderer.invoke("roundhouse:operation", name, args);
  if (!response.ok) {
    const error = new Error(response.error.message);
    error.code = response.error.code;
    error.status = response.error.status;
    throw error;
  }
  return response.value;
};
const subscribe = (name, callback) => {
  if (typeof callback !== "function") throw new Error("Invalid event subscriber.");
  const handler = (_, data) => callback(data);
  ipcRenderer.on(name, handler);
  return () => ipcRenderer.removeListener(name, handler);
};
const api = {};
for (const name of [
  "accounts",
  "accountLogin",
  "accountPlaybackLogin",
  "accountDisconnect",
  "library",
  "setCategoryRule",
  "setStreamerHidden",
  "takeNotification",
  "searchChannels",
  "followChannel",
  "unfollowChannel",
  "unfollowStreamer",
  "linkStreamers",
  "unlinkStreamer",
  "openPlatform",
  "stop",
  "control",
  "bounds",
  "videoPointer",
  "videoOverlayRegions",
  "fullscreen",
  "sessionOpen",
  "sessionSource",
  "sessionRevive",
  "sessionClose",
  "sessionStopAll",
  "sessionBounds",
  "sessionControl",
  "sessionListen",
  "sessionMain",
  "sendChat",
  "chatHistory",
  "kickChatParticipants",
  "kickChatSubscribe",
  "kickChatUnsubscribe",
  "chatEmotes",
  "settings",
  "saveSettings",
  "multiviewGroups",
  "multiviewGroupSources",
  "saveMultiviewGroup",
  "removeMultiviewGroup",
  "openExternal",
])
  api[name] = (...args) => operation(name, ...args);
for (const [name, event] of Object.entries({
  onAccounts: "accounts",
  onLibrary: "library",
  onPlayer: "player",
  onFullscreen: "fullscreen",
  onSession: "session",
  onSettings: "settings",
  onKickChat: "kick-chat",
  onNotification: "notification",
}))
  api[name] = (callback) => subscribe(`roundhouse:${event}`, callback);
for (const action of ["minimize", "maximize", "close"])
  api[action] = () => ipcRenderer.send("roundhouse:window", action);
contextBridge.exposeInMainWorld("roundhouse", api);
