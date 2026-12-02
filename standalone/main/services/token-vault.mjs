import { app, safeStorage } from "electron";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

// This file is separate from renderer-accessible application preferences.
export class TokenVault {
  pending = Promise.resolve();
  get path() { return join(app.getPath("userData"), "accounts", "oauth.enc"); }
  available() {
    return safeStorage.isEncryptionAvailable() && (!safeStorage.getSelectedStorageBackend || safeStorage.getSelectedStorageBackend() !== "basic_text");
  }
  async read() {
    if (!this.available()) throw new Error("Secure account storage is unavailable on this computer.");
    try {
      const data = JSON.parse(safeStorage.decryptString(await readFile(this.path)));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid account storage.");
      return data;
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw Object.assign(new Error("Saved accounts could not be unlocked. Disconnect to reset local sign-in storage, then reconnect your accounts."), { code: "VAULT_LOCKED" });
    }
  }
  async get(platform) { await this.pending; return (await this.read())[platform] || null; }
  set(platform, value) {
    const next = this.pending.catch(() => {}).then(async () => {
      let data;
      try { data = await this.read(); }
      catch (error) {
        // Disconnect is an explicit reset signal. Preserve the original encrypted
        // file for recovery; a new login alone must never discard other accounts.
        if (value !== null || error.code !== "VAULT_LOCKED") throw error;
        await rename(this.path, join(app.getPath("userData"), "accounts", `oauth.invalid-${Date.now()}.enc`));
        data = {};
      }
      if (value) data[platform] = value;
      else delete data[platform];
      await mkdir(join(app.getPath("userData"), "accounts"), { recursive: true });
      await writeFile(`${this.path}.tmp`, safeStorage.encryptString(JSON.stringify(data)));
      await rename(`${this.path}.tmp`, this.path);
    });
    this.pending = next;
    return next;
  }
}
