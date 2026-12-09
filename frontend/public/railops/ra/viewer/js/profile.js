// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (c) 2026 Tophacks - see NOTICE (attribution required; commercial use needs a licence)
// Chainage profiles with railwayassets.geometry.alignment semantics, for TrainL1JS options:
//   gradient:   piecewiseLinear([[s, grade], ...])       (Alignment.grade: linear between breakpoints, held outside;
//                                                         two breakpoints at the same s make a step)
//   speedLimit: stepLimits([[s_start, m/s or null], ...]) (Alignment.speed_limit: last start <= s; before the first
//                                                         start, the first value; null = no limit = Infinity)

export function piecewiseLinear(breaks) {
  const s = breaks.map((b) => b[0]), v = breaks.map((b) => b[1]);
  return (x) => {
    if (x <= s[0]) return v[0];
    if (x >= s[s.length - 1]) return v[v.length - 1];
    let i = 0;
    for (let k = 0; k < s.length; k++) if (s[k] <= x) i = k;       // bisect_right - 1
    if (s[i + 1] === s[i]) return v[i + 1];
    return v[i] + (v[i + 1] - v[i]) * (x - s[i]) / (s[i + 1] - s[i]);
  };
}

export function stepLimits(limits) {
  if (!limits || !limits.length) return () => Infinity;
  const s = limits.map((l) => l[0]), v = limits.map((l) => (l[1] === null || l[1] === undefined ? Infinity : l[1]));
  return (x) => {
    let i = -1;
    for (let k = 0; k < s.length; k++) if (s[k] <= x) i = k;
    return v[Math.max(i, 0)];
  };
}
