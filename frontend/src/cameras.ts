export const TRIPLE_VIEW = '__triple__';

export function cameraName(value: string) {
  const key = value.replace('observation.images.', '');
  if (key === 'head') return '头部视角';
  if (key === 'top') return '顶部视角';
  if (key === 'front') return '前方视角';
  if (/^(left_)+wrist$/.test(key)) return '左腕视角';
  if (/^(right_)+wrist$/.test(key)) return '右腕视角';
  const tactile = key.match(/^(left|right)_(?:left_|right_)*tactile_(left|right)$/);
  if (tactile)
    return `${tactile[1] === 'left' ? '左手' : '右手'} · ${tactile[2] === 'left' ? '左' : '右'}触觉`;
  return key;
}

export function tripleCameras(cameras: string[]) {
  const head =
    cameras.find((key) => /(?:^|\.)head$/.test(key)) ||
    cameras.find((key) => /(?:head|front|top)/i.test(key) && !/wrist|tactile/i.test(key));
  const left = cameras.find((key) => /(?:^|\.)(left_)+wrist$/.test(key));
  const right = cameras.find((key) => /(?:^|\.)(right_)+wrist$/.test(key));
  return head && left && right ? { left, head, right } : null;
}
