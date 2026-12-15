// Métricas objetivas de velas usadas pelas 3 estratégias.
// Nada aqui depende de DOM: o motor roda também em Node (testes) e
// poderá rodar dentro de um worker/nativo.

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const mean = (values) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

export const body = (c) => Math.abs(c.c - c.o);

export const range = (c) => Math.max(c.h - c.l, 1e-9);

export const bodyRatio = (c) => body(c) / range(c);

export const direction = (c) => (c.c > c.o ? 1 : c.c < c.o ? -1 : 0);

export const upperWick = (c) => c.h - Math.max(c.o, c.c);

export const lowerWick = (c) => Math.min(c.o, c.c) - c.l;

export const wickRatio = (c, side) =>
  (side === 'up' ? upperWick(c) : lowerWick(c)) / range(c);

export function ema(values, period = 9) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  let prev = values[0];
  return values.map((value, index) => {
    prev = index === 0 ? value : value * k + prev * (1 - k);
    return prev;
  });
}

export function regressionSlope(values) {
  const n = values.length;
  if (n < 2) return 0;
  const xMean = (n - 1) / 2;
  const yMean = mean(values);
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = i - xMean;
    numerator += dx * (values[i] - yMean);
    denominator += dx * dx;
  }
  return denominator === 0 ? 0 : numerator / denominator;
}

export function countRun(candles, dir) {
  let count = 0;
  for (let i = candles.length - 1; i >= 0; i -= 1) {
    if (direction(candles[i]) === dir) count += 1;
    else break;
  }
  return count;
}

/**
 * Leitura única do cenário: inclinação, média visual, topo/fundo relevante.
 * Tudo normalizado pelo range médio (ATR visual) para funcionar em qualquer par.
 */
export function analyzeContext(candles) {
  const n = candles.length;
  const last = candles[n - 1];
  const recent = candles.slice(-10);
  const avgRange = Math.max(mean(recent.map(range)), 1e-9);

  const windowCandles = candles.slice(-26);
  const closes = windowCandles.map((c) => c.c);
  const emaValues = ema(closes, 9);
  const emaNow = emaValues[emaValues.length - 1];
  const emaSlope =
    (emaNow - emaValues[Math.max(0, emaValues.length - 4)]) / avgRange;

  const struct = candles.slice(-22);
  const prior = struct.slice(0, Math.max(1, struct.length - 2));
  const resistance = Math.max(...prior.map((c) => c.h));
  const support = Math.min(...prior.map((c) => c.l));

  const slopeRaw = regressionSlope(closes.slice(-Math.min(12, closes.length)));
  const slopeNorm = slopeRaw / avgRange;

  let trendDir = 0;
  if (slopeNorm >= 0.16 && emaSlope > 0.02) trendDir = 1;
  else if (slopeNorm <= -0.16 && emaSlope < -0.02) trendDir = -1;

  const trendStrength = clamp(Math.abs(slopeNorm) / 0.9, 0, 1);
  const distanceToResistance = (resistance - last.c) / avgRange;
  const distanceToSupport = (last.c - support) / avgRange;

  return {
    avgRange,
    emaNow,
    emaSlope,
    slopeNorm,
    trendDir,
    trendStrength,
    resistance,
    support,
    distanceToResistance,
    distanceToSupport,
    runUp: countRun(candles.slice(0, -1), 1),
    runDown: countRun(candles.slice(0, -1), -1),
    last,
  };
}
