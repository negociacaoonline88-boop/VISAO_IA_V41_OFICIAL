// Banco de simulação comparativo.
// TODAS as estratégias disponíveis (iniciais + objetivas) passam exatamente
// pelo mesmo teste retrospectivo nas últimas N velas fechadas do timeframe
// real: taxa de acerto geral, taxa na sub-janela recente, quantidade de
// amostras válidas, resultado líquido com o payout configurado e drawdown
// máximo. Nenhuma estratégia recebe tratamento privilegiado.

import { clamp, mean } from './candles.js';
import { wilsonLower } from './scenario.js';
import {
  ALL_STRATEGY_KEYS,
  STRATEGY_EXPIRATIONS,
  STRATEGY_FAMILY,
  STRATEGY_LABEL,
  runStrategies,
} from './strategies.js';

export const DEFAULT_PAYOUT = 0.87;
export const DEFAULT_WINDOW = 90;
// Amostra mínima para uma estratégia disputar a seleção final.
export const MIN_BANK_SAMPLES = 6;
const MAX_HORIZON = 3;

const round2 = (value) => Math.round(value * 100) / 100;

/** Drawdown máximo (em unidades de stake) de uma sequência de resultados. */
export function maxDrawdownOf(wins, payout) {
  let equity = 0;
  let peak = 0;
  let drawdown = 0;
  for (const win of wins) {
    equity += win ? payout : -1;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, peak - equity);
  }
  return drawdown;
}

/**
 * Simula cada estratégia vela a vela nas últimas `window` velas fechadas.
 * A leitura é feita só com velas ANTERIORES ao resultado (prefixo), então não
 * há vazamento de futuro: a entrada é o fechamento da vela de sinal (abertura
 * da vela seguinte) e a saída é o FECHAMENTO EXATO da vela k depois — o tempo
 * é sempre tempo de vela do timeframe ativo, nunca um relógio genérico.
 * Para cada janela o banco guarda também a margem percorrida (MFE/MAE em ATR),
 * que é o que mostra se a ação precisava de 1, 2 ou 3 velas para concluir.
 */
export function backtestStrategies(candles, timeframeSeconds, options = {}) {
  const tf = Math.max(1, Math.round(Number(timeframeSeconds) || 60));
  const payout = clamp(
    Number.isFinite(options.payout) ? Number(options.payout) : DEFAULT_PAYOUT,
    0.5,
    1,
  );
  const windowSize = clamp(Math.round(Number(options.window) || DEFAULT_WINDOW), 40, 180);
  const lastClosed = candles.length - 1;
  const first = Math.max(30, lastClosed - windowSize);
  const lastSignal = lastClosed - MAX_HORIZON;

  const empty = {
    candles: 0,
    seconds: 0,
    samples: 0,
    wins: 0,
    losses: 0,
    rate: 0,
    recentRate: 0,
    recentSamples: 0,
    net: 0,
    maxDrawdown: 0,
    wilson: 0,
    score: 0,
  };

  const book = new Map();
  for (const key of ALL_STRATEGY_KEYS) {
    book.set(key, {
      key,
      label: STRATEGY_LABEL[key] || key,
      family: STRATEGY_FAMILY[key] || key,
      byCandles: new Map(),
    });
  }

  const record = (key, horizon) => {
    const bucket = book.get(key).byCandles;
    if (!bucket.has(horizon)) bucket.set(horizon, []);
    return bucket.get(horizon);
  };

  // Margem percorrida até o fechamento da vela alvo: excursão favorável (MFE)
  // e adversa (MAE) em unidades de ATR do cenário.
  const excursion = (entry, dir, from, to) => {
    let mfe = 0;
    let mae = 0;
    for (let j = from; j <= to; j += 1) {
      const candle = candles[j];
      if (!candle) continue;
      if (dir === 1) {
        mfe = Math.max(mfe, candle.h - entry);
        mae = Math.max(mae, entry - candle.l);
      } else {
        mfe = Math.max(mfe, entry - candle.l);
        mae = Math.max(mae, candle.h - entry);
      }
    }
    return { mfe, mae };
  };

  if (lastSignal >= first) {
    for (let t = first; t <= lastSignal; t += 1) {
      const prefix = candles.slice(0, t + 1);
      const { results, ctx } = runStrategies(prefix);
      const atr = Math.max(ctx?.avgRange || 0, 1e-9);
      for (const result of results) {
        if (result.status !== 'valid') continue;
        if (result.direction !== 1 && result.direction !== -1) continue;
        const entry = candles[t].c;
        for (const horizon of STRATEGY_EXPIRATIONS[result.key] || [1, 2]) {
          const exitIndex = t + horizon;
          if (exitIndex > lastClosed) continue;
          const exit = candles[exitIndex].c;
          const win = result.direction === 1 ? exit > entry : exit < entry;
          const { mfe, mae } = excursion(entry, result.direction, t + 1, exitIndex);
          const mfeAtr = mfe / atr;
          const finalMoveAtr = result.direction === 1 ? (exit - entry) / atr : (entry - exit) / atr;
          const sustained = win && (mfeAtr < 1e-9 || finalMoveAtr >= mfeAtr * 0.35);
          record(result.key, horizon).push({
            t,
            win,
            mfe: mfe / atr,
            mae: mae / atr,
            move: (exit - entry) / atr,
            sustained,
          });
        }
      }
    }
  }

  const recentFrom = first + Math.floor((lastSignal - first) * 0.6);
  const entries = [];

  for (const item of book.values()) {
    let best = null;
    for (const [horizon, signals] of [...item.byCandles.entries()].sort((a, b) => a[0] - b[0])) {
      const samples = signals.length;
      if (!samples) continue;
      const wins = signals.filter((signal) => signal.win).length;
      const losses = samples - wins;
      const rate = wins / samples;
      const recent = signals.filter((signal) => signal.t >= recentFrom);
      const recentWins = recent.filter((signal) => signal.win).length;
      const recentRate = recent.length ? recentWins / recent.length : rate;
      const net = round2(wins * payout - losses);
      const maxDrawdown = round2(maxDrawdownOf(signals.map((signal) => signal.win), payout));
      const lower = wilsonLower(wins, samples);
      const winSamples = signals.filter((signal) => signal.win);
      const avgMargin = winSamples.length
        ? round2(mean(winSamples.map((signal) => signal.mfe)))
        : 0;
      const adverse = round2(mean(signals.map((signal) => signal.mae)) || 0);
      const avgMove = round2(mean(signals.map((signal) => signal.move)) || 0);
      const sustainedWins = winSamples.filter((signal) => signal.sustained).length;
      const sustentation = winSamples.length ? round2(sustainedWins / winSamples.length) : 0;
      const ddPenalty = Math.min(1, maxDrawdown / Math.max(4, samples * 0.6));
      const netRatio = clamp(0.5 + net / (samples * 2), 0, 1);
      const sustPenalty = sustentation < 0.55 ? (0.55 - sustentation) * 0.2 : 0;
      const score = Math.round(
        clamp(
          0.45 * lower + 0.3 * recentRate + 0.15 * netRatio + 0.1 * (1 - ddPenalty) - sustPenalty,
          0,
          1,
        ) * 100,
      );
      const candidate = {
        candles: horizon,
        seconds: horizon * tf,
        samples,
        wins,
        losses,
        rate: round2(rate),
        recentRate: round2(recentRate),
        recentSamples: recent.length,
        net,
        maxDrawdown,
        avgMargin,
        adverse,
        avgMove,
        sustentation,
        sustentacao: sustentation,
        exactClose: true,
        wilson: round2(lower),
        score,
      };
      if (
        !best ||
        candidate.score > best.score ||
        (candidate.score === best.score && candidate.samples > best.samples)
      ) {
        best = candidate;
      }
    }

    if (!best) {
      entries.push({
        ...item,
        ...empty,
        eligible: false,
        reason: 'sem leitura válida nesta janela',
      });
      continue;
    }

    const eligible = best.samples >= MIN_BANK_SAMPLES;
    entries.push({
      key: item.key,
      label: item.label,
      family: item.family,
      ...best,
      eligible,
      reason: eligible ? '' : `amostra insuficiente (${best.samples} < ${MIN_BANK_SAMPLES})`,
    });
  }

  entries.sort(
    (a, b) =>
      Number(b.eligible) - Number(a.eligible) ||
      b.score - a.score ||
      b.samples - a.samples ||
      a.key.localeCompare(b.key),
  );
  const ranking = entries.map((entry, index) => ({ ...entry, rank: index + 1 }));

  return {
    window: {
      from: first,
      to: lastSignal,
      candles: Math.max(0, lastSignal - first + 1),
      requested: windowSize,
    },
    // Toda amostra é medida da abertura da vela seguinte ao sinal até o
    // fechamento exato da vela alvo do timeframe ativo.
    timeAnchor: {
      basis: 'fechamento exato das velas',
      timeframeSeconds: tf,
      horizons: [1, 2, 3],
    },
    timeframeSeconds: tf,
    payout,
    minSamples: MIN_BANK_SAMPLES,
    entries: ranking,
    ranking,
    best: ranking.find((entry) => entry.eligible) || null,
    coverage: entries.filter((entry) => entry.samples > 0).length,
  };
}
