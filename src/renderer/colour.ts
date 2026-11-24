import type { Tokens } from '../shared/appearance';

// WCAG contrast (sRGB luminance ratio)
function lin(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function gam(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

function rgb(h: string): [number, number, number] {
  let hex = h.replace('#', '');
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function lum(h: string): number {
  const [r, g, b] = rgb(h).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// OKLab colour space
function oklab([r, g, b]: [number, number, number]): [number, number, number] {
  [r, g, b] = [r, g, b].map(lin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// Machado, Oliveira and Fernandes 2009, severity 1, in linear RGB
const CVD_MATRICES = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

export type Cvd = 'protanopia' | 'deuteranopia' | 'tritanopia';

export const CVD_MIN: Record<Cvd | 'typical', number> = {
  typical: 0.06,
  protanopia: 0.06,
  deuteranopia: 0.06,
  tritanopia: 0.04,
};

function sim(h: string, M: number[][] | null): [number, number, number] {
  if (!M) return rgb(h);
  const v = rgb(h).map(lin);
  return M.map((r) => gam(Math.min(1, Math.max(0, r[0] * v[0] + r[1] * v[1] + r[2] * v[2])))) as [
    number,
    number,
    number
  ];
}

function dEInternal(a: string, b: string, M: number[][] | null): number {
  const p = oklab(sim(a, M));
  const q = oklab(sim(b, M));
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

export function dE(a: string, b: string, kind: Cvd | 'typical'): number {
  const M = kind === 'typical' ? null : CVD_MATRICES[kind];
  return dEInternal(a, b, M);
}

export function cvdGap(v: Pick<Tokens, 'teal' | 'wait' | 'late'>, kind: Cvd | 'typical'): number {
  const M = kind === 'typical' ? null : CVD_MATRICES[kind];
  return Math.min(dEInternal(v.teal, v.wait, M), dEInternal(v.teal, v.late, M), dEInternal(v.wait, v.late, M));
}
