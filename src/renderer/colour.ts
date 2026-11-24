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

// Convert hex to RGB array (also accepts #RGB format)
function hex(v: [number, number, number]): string {
  return '#' + v.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

// Convert OKLab to hex
function labHex([L, a, b]: [number, number, number]): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return hex([
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ].map((c) => gam(Math.min(1, Math.max(0, c)))) as [number, number, number]);
}

// Mix two colors in OKLab space
export function mix(x: string, y: string, t: number): string {
  const p = oklab(rgb(x));
  const q = oklab(rgb(y));
  return labHex(p.map((v, i) => v + (q[i] - v) * t) as [number, number, number]);
}

// The soft and line variants, worked out from a base colour. Order matters: later ones read earlier ones.
export const DERIVE: Record<string, { from: string[]; f: (v: Tokens, dark: boolean) => string }> = {
  'bar-2': { from: ['win', 'side'], f: (v) => mix(v.win, v.side, 0.3) },
  fill: { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.09 : 0.05) },
  'fill-2': { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.16 : 0.14) },
  'fill-3': { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.12 : 0.09) },
  'rv-page': { from: ['win', 'side'], f: (v) => mix(v.win, v.side, 0.6) },
  col: { from: ['win', 'side'], f: (v) => mix(v.win, v.side, 0.5) },
  conn: { from: ['win', 'ink'], f: (v) => mix(v.win, v.ink, 0.08) },
  'todo-bg': { from: ['side', 'ink'], f: (v) => mix(v.side, v.ink, 0.05) },
  'field-off': { from: ['field', 'side'], f: (v) => mix(v.field, v.side, 0.6) },
  'mark-jack': { from: ['win', 'ink', 'page'], f: (v, d) => d ? mix(v.page, '#000000', 0.4) : mix(v.win, v.ink, 0.07) },
  panel: { from: ['win', 'side', 'ink', 'card'], f: (v, d) => {
    const h = d ? mix(v.card, v.fill, 0.5) : v['bar-2'];
    const [r, g, b] = rgb(h);
    return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},0.97)`;
  }},
  'on-ink': { from: ['win'], f: (v) => v.win },
  'code-bg': { from: ['ink', 'page'], f: (v, d) => d ? mix(v.page, '#000000', 0.2) : v.ink },
  'code-ink': { from: ['ink', 'win'], f: (v, d) => d ? v.ink : mix(v.win, v.ink, 0.1) },
  idle: { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.35 : 0.28) },
  'off-ring': { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.42 : 0.36) },
  'send-off': { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.28 : 0.33) },
  'teal-soft': { from: ['teal', 'win'], f: (v, d) => mix(v.teal, v.win, d ? 0.9 : 0.93) },
  'col-now': { from: ['teal', 'win'], f: (v, d) => mix(v.teal, v.win, d ? 0.82 : 0.92) },
  brand: { from: ['teal'], f: (v) => v.teal },
  'wait-soft': { from: ['wait', 'win'], f: (v, d) => mix(v.wait, v.win, d ? 0.84 : 0.95) },
  'wait-line': { from: ['wait', 'win'], f: (v, d) => mix(v.wait, v.win, d ? 0.65 : 0.72) },
  'mark-wait': { from: ['wait'], f: (v, d) => d ? v.wait : mix(v.wait, '#FFC24D', 0.45) },
  'late-soft': { from: ['late', 'win'], f: (v, d) => mix(v.late, v.win, d ? 0.82 : 0.9) },
  'late-line': { from: ['late', 'win'], f: (v, d) => mix(v.late, v.win, d ? 0.62 : 0.72) },
  'failed-bg': { from: ['late', 'win'], f: (v, d) => mix(v.late, v.win, d ? 0.86 : 0.96) },
  divider: { from: ['side', 'ink'], f: (v, d) => mix(v.side, v.ink, d ? 0.16 : 0.17) },
  'field-line': { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.2 : 0.16) },
  dash: { from: ['win', 'ink'], f: (v, d) => mix(v.win, v.ink, d ? 0.25 : 0.27) },
  focus: { from: ['teal', 'win'], f: (v, d) => mix(v.teal, v.win, d ? 0.15 : 0.45) },
};

// Set a token, then re-derive every automatic token that depends on it (and on those, in order)
export function setToken(v: Tokens, pinned: Set<string>, dark: boolean, token: string, value: string): void {
  const changed = new Set<string>([token]);
  v[token] = value;
  if (DERIVE[token]) pinned.add(token);

  for (const [k, { from, f }] of Object.entries(DERIVE)) {
    if (pinned.has(k) || k === token || !from.some((x) => changed.has(x))) continue;
    v[k] = f(v, dark);
    changed.add(k);
  }
}

// The 14 text pairs checked for contrast
export const TEXT_PAIRS: readonly [string, string][] = [
  ['ink', 'page'],
  ['ink', 'win'],
  ['ink-2', 'win'],
  ['ink-2', 'side'],
  ['teal', 'win'],
  ['ink-3', 'win'],
  ['ink-3', 'side'],
  ['ink-3', 'fill'],
  ['late', 'late-soft'],
  ['wait', 'wait-soft'],
  ['on-teal', 'teal'],
  ['on-teal', 'wait'],
  ['on-teal', 'late'],
  ['teal', 'teal-soft'],
];

// Find text pairs failing the contrast bar
export function failingPairs(v: Tokens, bar = 4.5): { fg: string; bg: string; ratio: number }[] {
  return TEXT_PAIRS
    .filter(([fg, bg]) => contrast(v[fg], v[bg]) < bar)
    .map(([fg, bg]) => ({ fg, bg, ratio: contrast(v[fg], v[bg]) }));
}

// Find pairs among teal, wait and late that are too close
export function closeColours(v: Tokens): { a: 'teal' | 'wait'; b: 'wait' | 'late'; kinds: (Cvd | 'typical')[] }[] {
  const result: { a: 'teal' | 'wait'; b: 'wait' | 'late'; kinds: (Cvd | 'typical')[] }[] = [];
  const pairs: [('teal' | 'wait'), ('wait' | 'late')][] = [
    ['teal', 'wait'],
    ['teal', 'late'],
    ['wait', 'late'],
  ];

  for (const [a, b] of pairs) {
    const kinds: (Cvd | 'typical')[] = [];
    for (const kind of ['typical', 'protanopia', 'deuteranopia', 'tritanopia'] as const) {
      const minGap = CVD_MIN[kind];
      if (dE(v[a], v[b], kind) < minGap) {
        kinds.push(kind);
      }
    }
    if (kinds.length > 0) {
      result.push({ a, b, kinds });
    }
  }

  return result;
}
