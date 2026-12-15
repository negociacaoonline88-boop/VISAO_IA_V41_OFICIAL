// Detecção de regime de mercado no fechamento da vela.
// Classifica o cenário recente em tendência definida, lateralização/faixa
// estreita, alta volatilidade/expansão ou travado/ruído excessivo. O regime é
// aplicado a TODAS as estratégias (iniciais e novas): quando o cenário está
// travado, sujo ou sem encaixe limpo, o motor exerce o direito de não operar.

import { bodyRatio, mean, range } from './candles.js';

export const REGIME_LABEL = {
  trend: 'tendência definida',
  range: 'lateralização/faixa estreita',
  expansion: 'alta volatilidade/expansão',
  blocked: 'travado/ruído excessivo',
};

function flipsIn(candles) {
  let flips = 0;
  for (let i = 1; i < candles.length; i += 1) {
    const a = Math.sign(candles[i - 1].c - candles[i - 1].o);
    const b = Math.sign(candles[i].c - candles[i].o);
    if (a !== 0 && b !== 0 && a !== b) flips += 1;
  }
  return flips;
}

/**
 * Regime recente do par/timeframe.
 *
 * - blocked: faixa comprimida sem espaço, velas atípicas sem força real ou
 *   alternância excessiva — nenhuma estratégia deve forçar sinal;
 * - expansion: amplitude recente muito acima do normal — só estratégias com
 *   contexto de impulso/rejeição entram;
 * - trend: inclinação e EMAs alinhadas com faixa suficiente para projetar;
 * - range: faixa estreita sem direção dominante — contexto de reversão.
 */
export function detectRegime(candles, ctx) {
  const n = candles.length;
  if (n < 24 || !ctx) {
    return {
      key: 'blocked',
      label: REGIME_LABEL.blocked,
      tradeable: false,
      reason: 'Aguardando velas suficientes para classificar o regime.',
      metrics: null,
    };
  }

  const avg = Math.max(ctx.avgRange, 1e-9);
  const window = candles.slice(-10);
  const high = Math.max(...window.map((c) => c.h));
  const low = Math.min(...window.map((c) => c.l));
  const width = (high - low) / avg;
  const recentRange = mean(candles.slice(-5).map(range)) / avg;
  const bodies = mean(window.map(bodyRatio));
  const flips = flipsIn(window);
  const slope = Math.abs(ctx.slopeNorm ?? 0);
  const trendStrength = ctx.trendStrength ?? 0;

  const metrics = {
    width: Math.round(width * 100) / 100,
    recentRange: Math.round(recentRange * 100) / 100,
    bodies: Math.round(bodies * 100) / 100,
    flips,
    slope: Math.round(slope * 100) / 100,
  };

  const base = { metrics, reason: '' };

  // Travado: faixa comprimida REAL (sem espaço para a projeção) ou velas
  // atípicas/indecisas sem força — o motor não força sinal aqui.
  const compressed = width <= 1.9 && recentRange <= 0.95;
  const deadCandles = recentRange <= 0.6 && bodies <= 0.4;
  const noise = flips >= 7 && slope <= 0.14 && width <= 2.6;
  if (compressed || deadCandles || noise) {
    return {
      ...base,
      key: 'blocked',
      label: REGIME_LABEL.blocked,
      tradeable: false,
      reason: compressed
        ? 'Faixa comprimida sem espaço para a projeção.'
        : deadCandles
          ? 'Velas atípicas/sem força real — leitura descartada.'
          : 'Alternância excessiva sem direção — ruído.',
    };
  }

  if (recentRange >= 1.7 || width >= 5) {
    return {
      ...base,
      key: 'expansion',
      label: REGIME_LABEL.expansion,
      tradeable: true,
      reason: 'Expansão de volatilidade: amplitude recente muito acima do normal.',
    };
  }

  if (ctx.trendDir !== 0 && trendStrength >= 0.25 && width >= 2.1) {
    return {
      ...base,
      key: 'trend',
      label: REGIME_LABEL.trend,
      tradeable: true,
      reason: `${ctx.trendDir === 1 ? 'Alta' : 'Baixa'} com inclinação ${trendStrength >= 0.55 ? 'forte' : 'definida'} e faixa com espaço.`,
    };
  }

  return {
    ...base,
    key: 'range',
    label: REGIME_LABEL.range,
    tradeable: true,
    reason: 'Faixa lateral sem direção dominante — contexto de reversão à média.',
  };
}
