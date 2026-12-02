// Pure geometry shared by the desktop view and quality policy.
export function pictureSize(width, height, aspect = 16 / 9) {
  const w = Math.max(0, Math.min(width, height * aspect));
  return { width: w, height: w / aspect };
}

export function bestLayout(width, height, count, aspects = [], { gap = 6, toolbar = 36, padding = 0 } = {}) {
  width = Math.max(0, width - padding * 2);
  height = Math.max(0, height - padding * 2);
  if (!count || width <= 0 || height <= 0) return { columns: 1, rows: 1 };
  let best = { columns: 1, rows: count, area: -1 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const w = (width - (columns - 1) * gap) / columns;
    const h = (height - (rows - 1) * gap) / rows - toolbar;
    const sizes = Array.from({ length: count }, (_, i) => pictureSize(w, h, aspects[i] || 16 / 9));
    const area = sizes.reduce((sum, s) => sum + s.width * s.height, 0);
    if (area > best.area + 1) best = { columns, rows, area };
  }
  return best;
}

// Keep the balanced grid when it already fills the available picture area.
// Otherwise compare a larger Main with a strip of equally scaled companions.
export function mainLayout(width, height, count, main = 0, aspects = [], options = {}) {
  const { gap = 6, toolbar = 36, padding = 0, mainShare, mainAxis } = options;
  const grid = bestLayout(width, height, count, aspects, options);
  const w = Math.max(0, width - padding * 2),
    h = Math.max(0, height - padding * 2);
  const cellW = Math.max(0, (w - (grid.columns - 1) * gap) / grid.columns);
  const cellH = Math.max(0, (h - (grid.rows - 1) * gap) / grid.rows);
  const gridRects = Array.from({ length: count }, (_, i) => ({
    x: padding + (i % grid.columns) * (cellW + gap),
    y: padding + Math.floor(i / grid.columns) * (cellH + gap),
    width: cellW,
    height: cellH,
  }));
  const area = (rect, i) => {
    const p = pictureSize(rect.width, Math.max(0, rect.height - toolbar), aspects[i] || 16 / 9);
    return p.width * p.height;
  };
  const total = (rects) => rects.reduce((sum, rect, i) => sum + area(rect, i), 0);
  const baseline = total(gridRects);
  if (
    count < 2 ||
    !w ||
    !h ||
    main < 0 ||
    main >= count ||
    (mainShare == null && baseline >= w * Math.max(0, h - grid.rows * toolbar) * 0.92)
  )
    return gridRects;
  let best = gridRects,
    score = mainShare == null ? baseline + area(gridRects[main], main) * 0.3 : -1;
  const others = Array.from({ length: count }, (_, i) => i).filter((i) => i !== main);
  for (const vertical of [true, false]) {
    if (mainShare != null && mainAxis && vertical !== (mainAxis === "vertical")) continue;
    const start = mainShare == null ? 0.25 : 1 - Math.max(0.35, Math.min(0.75, mainShare));
    const end = mainShare == null ? 0.5 : start;
    for (let fraction = start; fraction <= end; fraction += 0.01) {
      const strip = (vertical ? w : h) * fraction;
      const rects = [];
      rects[main] = {
        x: padding + (vertical ? strip : 0),
        y: padding + (vertical ? 0 : strip),
        width: vertical ? w - strip : w,
        height: vertical ? h : h - strip,
      };
      const companionW = vertical ? strip : w;
      const companionH = vertical ? h : strip;
      const companionGrid = bestLayout(
        companionW,
        companionH,
        others.length,
        others.map((i) => aspects[i]),
        { gap, toolbar },
      );
      const spanW = (companionW - (companionGrid.columns - 1) * gap) / companionGrid.columns;
      const spanH = (companionH - (companionGrid.rows - 1) * gap) / companionGrid.rows;
      others.forEach((i, n) => {
        rects[i] = {
          x: padding + (n % companionGrid.columns) * (spanW + gap),
          y: padding + Math.floor(n / companionGrid.columns) * (spanH + gap),
          width: spanW,
          height: spanH,
        };
      });
      const sum = total(rects),
        mainArea = area(rects[main], main);
      const nextScore = sum + mainArea * 0.3;
      if (
        (mainShare != null ||
          (sum >= baseline * 0.92 &&
            mainArea > area(gridRects[main], main) * 1.15 &&
            others.every((i) => mainArea > area(rects[i], i) * 1.15))) &&
        nextScore > score + 1
      ) {
        best = rects;
        score = nextScore;
      }
    }
  }
  return best;
}

export function mainBoundary(rects, main) {
  if (rects.length < 2 || !rects[main]) return null;
  const primary = rects[main],
    others = rects.filter((_, i) => i !== main);
  const left = Math.min(...others.map((r) => r.x)),
    right = Math.max(...others.map((r) => r.x + r.width));
  const top = Math.min(...others.map((r) => r.y)),
    bottom = Math.max(...others.map((r) => r.y + r.height));
  if (right <= primary.x + 0.01 || left >= primary.x + primary.width - 0.01) {
    const atEnd = right <= primary.x + 0.01;
    return {
      orientation: "vertical",
      atEnd,
      x: (atEnd ? right + primary.x : primary.x + primary.width + left) / 2,
      y: Math.min(top, primary.y),
      length: Math.max(bottom, primary.y + primary.height) - Math.min(top, primary.y),
    };
  }
  if (bottom <= primary.y + 0.01 || top >= primary.y + primary.height - 0.01) {
    const atEnd = bottom <= primary.y + 0.01;
    return {
      orientation: "horizontal",
      atEnd,
      y: (atEnd ? bottom + primary.y : primary.y + primary.height + top) / 2,
      x: Math.min(left, primary.x),
      length: Math.max(right, primary.x + primary.width) - Math.min(left, primary.x),
    };
  }
  return null;
}

export function chooseQuality(qualities, width, height, scale = 1, currentId = null) {
  const video = qualities.filter((q) => q.height > 0).sort((a, b) => a.height - b.height);
  if (!video.length || width <= 0 || height <= 0) return null;
  const aspect = (video.at(-1).width || (video.at(-1).height * 16) / 9) / video.at(-1).height;
  const needed = pictureSize(width, height, aspect).height * scale;
  const selected = video.find((q) => q.height >= needed - 1) || video.at(-1);
  const current = video.find((q) => q.id === currentId);
  // Keep a little headroom at boundaries rather than oscillating during resize.
  if (current && selected.height > current.height && needed < current.height * 1.08) return current;
  if (current && selected.height < current.height && needed > selected.height * 0.92) return current;
  return selected;
}

export function choosePlaybackQuality(qualities, rect, scale = 1, currentId = null) {
  if (!rect) return null;
  if (rect.miniPlayer) {
    const video = qualities.filter((quality) => quality.height > 0);
    return video.find((quality) => quality.id === currentId) ||
      video.reduce((best, quality) => !best || quality.height > best.height ? quality : best, null);
  }
  return chooseQuality(qualities, rect.width, rect.height, scale, currentId);
}
