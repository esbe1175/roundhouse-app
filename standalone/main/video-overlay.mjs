// Hover changes the overlay's paint/input region, never its window visibility.
// Reopening the native window can animate the whole compositor surface even
// when its individual controls have no CSS transitions.
export function syncOverlayFullscreen({ owner, overlay, host, force = false }) {
  if (!owner || owner.isDestroyed() || !overlay || overlay.isDestroyed()) return;
  // A development app can load a newer main bundle while Windows keeps its
  // earlier native DLL mapped. Preserve ordinary overlays until it restarts
  // with the matching native build; repeated hover must never raise dialogs.
  if (typeof host?.overlayFullscreen !== "function") return;
  // The active HWND can be the controls popup, even though its owner is still
  // fullscreen. Tell the Shell about both parts of that fullscreen application.
  // Clear the explicit mark while hidden, and reapply before the next reveal.
  const fullscreen = owner.isVisible() && !owner.isMinimized() && owner.isFullScreen();
  return host.overlayFullscreen(overlay.getNativeWindowHandle(), fullscreen, force);
}

export function syncVideoOverlay({ owner, overlay, rects, modal, wasModal, host }) {
  if (!owner || owner.isDestroyed() || !overlay || overlay.isDestroyed()) return;
  syncOverlayFullscreen({ owner, overlay, host });
  const bounds = owner.getContentBounds();
  const current = overlay.getBounds();
  if (["x", "y", "width", "height"].some((key) => current[key] !== bounds[key])) overlay.setBounds(bounds);
  const zoom = owner.webContents.getZoomFactor();
  if (overlay.webContents.getZoomFactor() !== zoom) overlay.webContents.setZoomFactor(zoom);
  host.overlayRegions(
    overlay.getNativeWindowHandle(),
    rects.flatMap(({ x, y, width, height }) => [x * zoom, y * zoom, width * zoom, height * zoom]),
  );
  if (owner.isVisible() && !owner.isMinimized()) {
    // An empty native region is invisible and has no hit target. Keep that
    // window shown so the next hover only reveals the bars in their final place.
    if (!overlay.isVisible()) overlay.showInactive();
    if (modal) {
      // Background region/layout updates must not reactivate the application.
      // Deliberately returning to the owner restores modal focus separately.
      if (!wasModal && (owner.isFocused() || overlay.isFocused())) overlay.focus();
    } else if (overlay.isFocused() && (wasModal || !rects.length)) {
      owner.focus();
    }
  } else if (overlay.isVisible()) {
    overlay.hide();
  }
}
