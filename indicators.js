// Indicadores objetivos usados pelas estratégias avaliadas no FECHAMENTO da
// vela. Funções puras: mesmas entradas → mesmas saídas, sem DOM e sem estado,
// para rodar igual no app, no Node (checks) e em worker nativo.

import { mean } from './candles.js';

/** Série de EMA sobre uma lista de preços. */
export function emaValues(values, period = 9) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  let prev = values[0];
  return values.map((value, index) => {
    prev = index === 0 ? value : value * k + prev * (1 - k);
    return prev;
  });
}

/** RSI de Wilder (padrão 14). Devolve a série alinhada ao fim dos valores. */
export function rsiSeries(values, period = 14) {
  if (values.length < period + 1) return [];
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = values[i] - values[i - 1];
    if (delta > 0) gain += delta;
    else loss -= delta;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const out = [avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)];
  for (let i = period + 1; i < values.length; i += 1) {
    const delta = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(0, delta)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(0, -delta)) / period;
    out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  }
  return out;
}

/** Último RSI(period) ou null quando não há histórico suficiente. */
export function lastRsi(values, period = 14) {
  const series = rsiSeries(values, period);
  return series.length ? series[series.length - 1] : null;
}

/**
 * Bandas de Bollinger no fechamento (média 20, 2 desvios por padrão).
 * `widthBefore` é a largura de 5 velas atrás, usada para detectar bandas
 * abrindo com impulso forte (rompimento, não reversão à média).
 */
export function bollingerAt(values, period = 20, mult = 2) {
  if (values.length < period) return null;
  const window = values.slice(-period);
  const mid = mean(window);
  const variance = mean(window.map((value) => (value - mid) ** 2));
  const sd = Math.sqrt(variance);
  const upper = mid + sd * mult;
  const lower = mid - sd * mult;

  let widthBefore = upper - lower;
  if (values.length >= period + 5) {
    const before = values.slice(-period - 5, -5);
    const beforeMid = mean(before);
    const beforeSd = Math.sqrt(mean(before.map((value) => (value - beforeMid) ** 2)));
    widthBefore = beforeSd * mult * 2;
  }

  return {
    mid,
    upper,
    lower,
    width: upper - lower,
    widthBefore,
    expanding: widthBefore > 0 && upper - lower > widthBefore * 1.2,
  };
}

/** EMA rápida/lenta (9/21) e suas inclinações normalizadas pelo ATR. */
export function emaPairAt(closes, avgRange, fastPeriod = 9, slowPeriod = 21, lookback = 4) {
  if (closes.length < slowPeriod + lookback) return null;
  const fast = emaValues(closes, fastPeriod);
  const slow = emaValues(closes, slowPeriod);
  const last = closes.length - 1;
  const back = Math.max(0, last - lookback);
  const atr = Math.max(avgRange, 1e-9);
  const fastNow = fast[last];
  const slowNow = slow[last];
  return {
    fast: fastNow,
    slow: slowNow,
    fastSlope: (fastNow - fast[back]) / atr,
    slowSlope: (slowNow - slow[back]) / atr,
  };
}
