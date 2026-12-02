// Electron lifecycle policy, separate from windows and playback. The caller
// destroys player/renderer resources when a window closes; the tray owns only
// the lightweight background process and its live-status services.
export class BackgroundApp {
  constructor({
    app,
    Tray,
    Menu,
    icon,
    nativeTheme,
    getWindow,
    createWindow,
    onNotificationsEnabled = () => {},
    onError = () => {},
    platform = process.platform,
    background = process.argv.includes("--background"),
  }) {
    Object.assign(this, {
      app,
      Tray,
      Menu,
      nativeTheme,
      getWindow,
      createWindow,
      onNotificationsEnabled,
      onError,
      platform,
    });
    this.getIcon = typeof icon === "function" ? icon : () => icon;
    this.backgroundPending = background;
    this.preferences = {};
    this.tray = null;
    this.opening = null;
    this.disposed = false;
    this.startupValue = null;
  }

  capabilities() {
    return {
      trayAvailable: !!this.tray && !this.tray.isDestroyed(),
      startWithWindowsAvailable: this.platform === "win32" && this.app.isPackaged === true,
    };
  }

  report(error) {
    try {
      this.onError(error);
    } catch {
      // Failure reporting must not turn a native menu callback into an
      // unhandled rejection during window recreation or application shutdown.
    }
  }

  updateTrayIcon = () => {
    if (!this.capabilities().trayAvailable) return;
    try {
      const icon = this.getIcon();
      if (icon === this.activeIcon) return;
      this.tray.setImage(icon);
      this.activeIcon = icon;
    } catch (error) {
      this.report(error);
    }
  };

  start(preferences = {}) {
    this.disposed = false;
    if (!this.tray || this.tray.isDestroyed()) {
      this.nativeTheme?.off("updated", this.updateTrayIcon);
      let tray;
      try {
        const icon = this.getIcon();
        tray = new this.Tray(icon);
        tray.setToolTip("Roundhouse");
        tray.on("click", () => void this.show());
        tray.on("double-click", () => void this.show());
        this.tray = tray;
        this.activeIcon = icon;
        this.nativeTheme?.on("updated", this.updateTrayIcon);
      } catch (error) {
        tray?.destroy();
        this.tray = null;
        this.report(error);
      }
    }
    return this.sync(preferences);
  }

  sync(preferences = {}) {
    this.preferences = { ...preferences };
    const capabilities = this.capabilities();
    if (capabilities.startWithWindowsAvailable) {
      const enabled = preferences.startWithWindows === true;
      if (enabled !== this.startupValue) {
        try {
          this.app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: ["--background"] });
          this.startupValue = enabled;
        } catch (error) {
          this.report(error);
        }
      }
    }
    if (capabilities.trayAvailable) {
      try {
        const menu = this.Menu.buildFromTemplate([
          { label: "Open Roundhouse", click: () => void this.show() },
          {
            label: "Go-live notifications",
            type: "checkbox",
            checked: preferences.goLiveNotifications !== false,
            click: (item) => {
              void Promise.resolve()
                .then(() => this.onNotificationsEnabled(item.checked))
                .catch((error) => this.report(error));
            },
          },
          { type: "separator" },
          { label: "Quit", click: () => this.app.quit() },
        ]);
        this.tray.setContextMenu(menu);
      } catch (error) {
        this.report(error);
      }
    }
    return capabilities;
  }

  show() {
    if (this.disposed) return Promise.resolve(null);
    if (this.opening) return this.opening;
    this.opening = Promise.resolve()
      .then(async () => {
        let window = this.getWindow();
        if (!window || window.isDestroyed()) window = await this.createWindow();
        if (this.disposed || !window || window.isDestroyed()) return null;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        this.backgroundPending = false;
        return window;
      })
      .catch((error) => {
        this.report(error);
        return null;
      })
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  shouldKeepRunning(preferences = this.preferences) {
    return (
      !this.disposed &&
      this.capabilities().trayAvailable &&
      (preferences.closeToTray !== false || this.backgroundPending)
    );
  }

  dispose() {
    this.disposed = true;
    this.nativeTheme?.off("updated", this.updateTrayIcon);
    this.tray?.destroy();
    this.tray = null;
  }
}
