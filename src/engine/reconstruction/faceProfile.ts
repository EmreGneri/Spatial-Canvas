import type { YuzNoktasi } from '../vision/yuzTespit.ts';

// Paired landmarks from temple to chin. Keep only ratios, never source pixels.
export const cheeks = [
  [162,127,234,93,132,58,172,136,150,149,176,148,152],
  [389,356,454,323,361,288,397,365,379,378,400,377,152],
];

export function measureProfile(p: YuzNoktasi[], aspect: number) {
  if (!(aspect > 0) || p.length < 468 ||
      p.some(q => !Number.isFinite(q.x + q.y + q.z))) return null;
  const distance = (i: number, j: number) => Math.hypot(
    p[i].x-p[j].x, (p[i].y-p[j].y)/aspect, p[i].z-p[j].z);
  const width = distance(234,454);
  if (width < .045 || distance(10,152) < .75*width) return null;
  const yaw = (p[454].z-p[234].z)/width;
  const pitch = (p[152].z-p[10].z)/width;
  // Averaging opposite sides cancels the first-order effect of yaw.
  const curve = cheeks[0].map((l,i) =>
    ((p[l].z+p[cheeks[1][i]].z)*.5-p[1].z)/width);
  const shape = [Math.abs(yaw), pitch, ...[[10,152],[127,356],[172,397],
    [136,365],[150,379],[33,263],[1,152]].map(([a,b]) => distance(a,b)/width)];
  return {width, yaw, shape, curve};
}

export function matchProfile(query: NonNullable<ReturnType<typeof measureProfile>>,
  bank: {shape: number[], curve: number[]}[]) {
  const scales = [.3,.34,.14,.08,.08,.09,.1,.08,.1];
  const nearest = bank.map(row => {
    const d = row.shape.reduce((s,x,i) => s+((x-query.shape[i])/scales[i])**2,0);
    return {row,d};
  }).sort((a,b) => a.d-b.d).slice(0,3);
  if (!nearest.length || nearest[0].d > 24) return null;
  const total = nearest.reduce((s,r) => s+1/(.25+r.d),0);
  return query.curve.map((z,i) => {
    const mean = nearest.reduce((s,r) => s+r.row.curve[i]/(.25+r.d),0)/total;
    return z + .45*Math.max(-.12, Math.min(.12, mean-z));
  });
}
