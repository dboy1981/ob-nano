// Pixel size of a frame shape at a short side. Shared by synthesis, HTML scenes and rendering.
export function resolveCanvasSize(aspect = '9:16', resolution = '1080p') {
  const shortSide = resolution === '540p' ? 540 : (resolution === '720p' ? 720 : 1080);
  if (aspect === '16:9') return { width: Math.round(shortSide * 16 / 9), height: shortSide };
  if (aspect === '3:4') return { width: shortSide, height: Math.round(shortSide * 4 / 3 / 2) * 2 };
  if (aspect === '4:3') return { width: Math.round(shortSide * 4 / 3 / 2) * 2, height: shortSide };
  if (aspect === '21:9') return { width: Math.round(shortSide * 21 / 9 / 2) * 2, height: shortSide };
  if (aspect === '1:1') return { width: shortSide, height: shortSide };
  if (aspect === '4:5') return { width: shortSide, height: Math.round(shortSide * 5 / 4 / 2) * 2 };
  return { width: shortSide, height: Math.round(shortSide * 16 / 9) };
}
