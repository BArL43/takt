// The server gives us half-open ranges in its 30 fps source clock.
export function project(t, cuts) {
  let removed = 0;
  for (const [first,last] of cuts) removed += Math.max(0, Math.min(t,last/30) - first/30);
  return Math.max(0,t-removed);
}

export function unproject(t, cuts) {
  let original = t;
  for (const [first,last] of cuts) {
    if (original + 1e-6 < first/30) break;
    original += (last-first)/30;
  }
  return original;
}

export function nextPosition(t, cuts) {
  const match = cuts.find(([first,last])=>t+1e-6>=first/30 && t+1e-6<last/30);
  return match ? match[1]/30 : t;
}

export function editPeaks(peaks,cuts) {
  let start = 0;
  const out = [];
  for (const [first,last] of cuts) {
    out.push(...peaks.slice(start,first));
    start = last;
  }
  return out.concat(peaks.slice(start));
}

export const format = value=>Number(value.toFixed(2)).toLocaleString('ru')+' с';
export const clock = t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
