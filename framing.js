/**
 * Pure aspect-ratio framing and WYSIWYG video-crop math.
 * Exported as pure functions so Node.js unit tests can verify every case.
 */

export const ASPECT_RATIO_OPTIONS = [
  { key: 'full', label: 'เต็ม' },
  { key: '4:3', label: '4:3' },
  { key: '1:1', label: '1:1' },
  { key: '16:9', label: '16:9' }
];

const RATIO_BASE = {
  '4:3': 4 / 3,
  '1:1': 1,
  '16:9': 16 / 9
};

/**
 * Resolves the numeric width/height aspect ratio for the active frame.
 * In 'auto' mode, matches iPhone Camera behavior:
 *   portrait viewport -> 3:4 / 9:16, landscape viewport -> 4:3 / 16:9.
 *
 * @param {'full'|'4:3'|'1:1'|'16:9'} ratioKey
 * @param {number} stageW
 * @param {number} stageH
 * @param {'auto'|'portrait'|'landscape'} orientation
 * @returns {number}
 */
export function resolveTargetAspect(ratioKey, stageW, stageH, orientation = 'auto') {
  if (ratioKey === 'full' || !RATIO_BASE[ratioKey]) {
    return stageW / Math.max(1, stageH);
  }
  if (ratioKey === '1:1') {
    return 1;
  }
  const base = RATIO_BASE[ratioKey];
  const isLandscape =
    orientation === 'landscape'
      ? true
      : orientation === 'portrait'
        ? false
        : stageW >= stageH;

  return isLandscape ? base : 1 / base;
}

/**
 * Computes the centered overlay frame box inside the live stage viewport.
 * For non-full ratios, respects top/bottom safe padding so controls do not crowd the frame.
 *
 * @param {number} stageW
 * @param {number} stageH
 * @param {'full'|'4:3'|'1:1'|'16:9'} ratioKey
 * @param {'auto'|'portrait'|'landscape'} orientation
 * @param {{top?:number,right?:number,bottom?:number,left?:number}} insets
 */
export function computeFrameBox(
  stageW,
  stageH,
  ratioKey = 'full',
  orientation = 'auto',
  insets = { top: 0, right: 0, bottom: 0, left: 0 }
) {
  if (ratioKey === 'full' || !RATIO_BASE[ratioKey]) {
    return { x: 0, y: 0, width: stageW, height: stageH, isFull: true };
  }

  const targetAspect = resolveTargetAspect(ratioKey, stageW, stageH, orientation);
  const availX = insets.left || 0;
  const availY = insets.top || 0;
  const availW = Math.max(60, stageW - availX - (insets.right || 0));
  const availH = Math.max(60, stageH - availY - (insets.bottom || 0));

  let width = availW;
  let height = width / targetAspect;
  if (height > availH) {
    height = availH;
    width = height * targetAspect;
  }

  return {
    x: availX + (availW - width) / 2,
    y: availY + (availH - height) / 2,
    width,
    height,
    isFull: false
  };
}

/**
 * Maps a stage frame box back to exact pixel crop coordinates on the raw <video> element
 * assuming <video> renders with `object-fit: cover` filling (0, 0, stageW, stageH).
 * Guarantees captured JPEG matches the frame shown on screen pixel-for-pixel.
 *
 * @param {number} videoW
 * @param {number} videoH
 * @param {number} stageW
 * @param {number} stageH
 * @param {{x:number,y:number,width:number,height:number}} frameBox
 * @param {boolean} mirrored Horizontal mirror state of the <video> preview
 */
export function computeVideoCropForFrame(videoW, videoH, stageW, stageH, frameBox, mirrored = false) {
  const safeVW = Math.max(1, videoW);
  const safeVH = Math.max(1, videoH);
  const safeSW = Math.max(1, stageW);
  const safeSH = Math.max(1, stageH);

  // `object-fit: cover` scale and centered offset
  const scale = Math.max(safeSW / safeVW, safeSH / safeVH);
  const displayW = safeVW * scale;
  const displayH = safeVH * scale;
  const offsetX = (safeSW - displayW) / 2;
  const offsetY = (safeSH - displayH) / 2;

  // Map frameBox edges from stage coords -> raw video coords
  let left = (frameBox.x - offsetX) / scale;
  let right = (frameBox.x + frameBox.width - offsetX) / scale;
  let top = (frameBox.y - offsetY) / scale;
  let bottom = (frameBox.y + frameBox.height - offsetY) / scale;

  // When preview video is CSS-mirrored (`scaleX(-1)`), un-mirror the crop X window
  if (mirrored) {
    const newLeft = safeVW - right;
    const newRight = safeVW - left;
    left = newLeft;
    right = newRight;
  }

  // Clamp safely inside video bounds
  const sx = Math.max(0, Math.min(safeVW - 1, left));
  const sy = Math.max(0, Math.min(safeVH - 1, top));
  const maxW = safeVW - sx;
  const maxH = safeVH - sy;
  const sw = Math.max(1, Math.min(maxW, right - left));
  const sh = Math.max(1, Math.min(maxH, bottom - top));

  return {
    sx: Math.round(sx),
    sy: Math.round(sy),
    sw: Math.max(1, Math.round(sw)),
    sh: Math.max(1, Math.round(sh))
  };
}

/**
 * Formats a human-readable ratio badge label for gallery metadata.
 */
export function formatRatioLabel(ratioKey) {
  if (!ratioKey || ratioKey === 'full') return 'เต็ม';
  return ratioKey;
}
