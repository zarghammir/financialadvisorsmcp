// Ported from WealFlow main's image_too_large (apps/api/wealflow/intake/validate.py), so both
// apps refuse the same pictures: its stored renders are 800-1600 px wide and 16-20000 px tall.
const RENDER_WIDTHS = [800, 1200, 1600] as const;
const RENDER_HEIGHT_MIN = 16;
const RENDER_HEIGHT_MAX = 20_000;

export type PictureSizeProblem = 'unreadable' | 'too_large' | 'wrong_shape';

// Python's round(), which rounds halves to even, so edge cases match main.
const roundHalfToEven = (value: number): number =>
  Math.abs(value % 1) === 0.5 ? 2 * Math.round(value / 2) : Math.round(value);

const renderHeight = (width: number, height: number, renderWidth: number): number =>
  Math.max(1, roundHalfToEven((height * renderWidth) / width));

export const checkPictureSize = (
  rawWidth: number,
  rawHeight: number,
  maxImagePixels: number,
): PictureSizeProblem | undefined => {
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight)) {
    return 'unreadable';
  }
  const width = Math.ceil(Math.abs(rawWidth));
  const height = Math.ceil(Math.abs(rawHeight));
  if (width < 1 || height < 1) {
    return 'unreadable';
  }
  if (width * height > maxImagePixels) {
    return 'too_large';
  }
  const widestRender = Math.max(...RENDER_WIDTHS);
  const tallestHeight = renderHeight(width, height, widestRender);
  if (
    tallestHeight > RENDER_HEIGHT_MAX ||
    widestRender * tallestHeight > maxImagePixels ||
    renderHeight(width, height, Math.min(...RENDER_WIDTHS)) < RENDER_HEIGHT_MIN
  ) {
    return 'wrong_shape';
  }
  return undefined;
};
