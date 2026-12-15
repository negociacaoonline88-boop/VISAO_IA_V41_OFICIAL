// Módulo avançado de leitura do CONJUNTO de velas.
// Atua como camada especialista de diagnóstico: estrutura, ritmo, proporção,
// anatomia da vela de gatilho e score de confluência. Não substitui as 12
// estratégias nem a simulação; alimenta o filtro profissional, a premeditação
// e a escolha da janela de expiração.

import {
  body,
  bodyRatio,
  clamp,
  direction,
  lowerWick,
  mean,
  range,
  upperWick,
} from './candles.js';
import { emaValues } from './indicators.js';

// Piso de aprovação do conjunto de velas. Aberto para 66: leituras
// divididas continuam de fora, mas o conjunto deixa de reprovar um padrão
// que a estratégia vencedora já validou nos critérios próprios.
export const MIN_CONFLUENCE_SCORE = 66;
// Com a estratégia vencedora validada, um score logo abaixo do piso é leitura
// de fronteira: vira registro no card em vez de reprovar de novo o mesmo
// cenário que a regra própria já aprovou.
const VALIDATED_SCORE_TOLERANCE = 6;
// Leitura forte: só acima deste patamar o conjunto pode estender a janela para
// 3 velas. Abaixo disso a operação continua curta (1–2 velas).
export const STRONG_CONFLUENCE_SCORE = 88;

const round = (value, digits = 2) => {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const pct = (value) => `${Math.round(clamp(value, 0, 1) * 100)}%`;

const safePrice = (value) => (Number.isFinite(value) ? round(value, 8) : null);

const REACTION_STRATEGIES = new Set([
  'reversal',
  'rsiExtreme',
  'bollinger',
  'pinbar',
  'structural',
  'engulf',
]);

function pivotsOf(candles, lookback = 50) {
  const n = candles.length;
  const start = Math.max(1, n - lookback);
  const highs = [];
  const lows = [];
  for (let i = start; i < n - 1; i += 1) {
    const prev = candles[i - 1];
    const candle = candles[i];
    const next = candles[i + 1];
    if (
      candle.h >= prev.h &&
      candle.h >= next.h &&
      (candle.h > prev.h || candle.h > next.h)
    ) {
      highs.push({ index: i, price: candle.h });
    }
    if (
      candle.l <= prev.l &&
      candle.l <= next.l &&
      (candle.l < prev.l || candle.l < next.l)
    ) {
      lows.push({ index: i, price: candle.l });
    }
  }
  return { highs: highs.slice(-3), lows: lows.slice(-3) };
}

function readStructure(candles, ctx, avgRange) {
  const { highs, lows } = pivotsOf(candles, 50);
  const lastHighs = highs.slice(-2);
  const lastLows = lows.slice(-2);
  const tolerance = Math.max(avgRange * 0.06, 1e-9);
  const hh =
    lastHighs.length >= 2 && lastHighs[1].price > lastHighs[0].price + tolerance;
  const hl =
    lastLows.length >= 2 && lastLows[1].price > lastLows[0].price + tolerance;
  const lh =
    lastHighs.length >= 2 && lastHighs[1].price < lastHighs[0].price - tolerance;
  const ll =
    lastLows.length >= 2 && lastLows[1].price < lastLows[0].price - tolerance;
  const slope = Number.isFinite(ctx?.slopeNorm) ? ctx.slopeNorm : 0;
  const emaSlope = Number.isFinite(ctx?.emaSlope) ? ctx.emaSlope : 0;

  let key = 'range';
  let label = 'Lateralização';
  let directionValue = 0;
  let clarity = 0;

  if ((hh && hl) || (hh && !ll && slope >= 0.16) || (hl && !lh && slope >= 0.2)) {
    key = 'up';
    label = 'Tendência de Alta';
    directionValue = 1;
    clarity = hh && hl ? 100 : 76;
  } else if (
    (lh && ll) ||
    (ll && !hh && slope <= -0.16) ||
    (lh && !hl && slope <= -0.2)
  ) {
    key = 'down';
    label = 'Tendência de Baixa';
    directionValue = -1;
    clarity = lh && ll ? 100 : 76;
  } else if (Math.abs(slope) >= 0.28 && emaSlope !== 0) {
    key = slope > 0 ? 'up' : 'down';
    label = slope > 0 ? 'Tendência de Alta' : 'Tendência de Baixa';
    directionValue = slope > 0 ? 1 : -1;
    clarity = 58;
  } else {
    const window = candles.slice(-Math.min(20, candles.length));
    const amplitude = Math.max(...window.map((c) => c.h)) - Math.min(...window.map((c) => c.l));
    clarity = amplitude <= avgRange * 3.2 ? 72 : 50;
  }

  return {
    key,
    label,
    direction: directionValue,
    clarity,
    swings: {
      highs: highs.map((item) => ({ price: safePrice(item.price), index: item.index })),
      lows: lows.map((item) => ({ price: safePrice(item.price), index: item.index })),
      hh,
      hl,
      lh,
      ll,
    },
  };
}

function readEmaFlow(candles, avgRange) {
  const closes = candles.slice(-Math.min(60, candles.length)).map((c) => c.c);
  const ema9 = emaValues(closes, 9);
  const ema21 = emaValues(closes, 21);
  const ema50 = emaValues(closes, 50);
  const last = closes.length - 1;
  const back = Math.max(0, last - 4);
  const slopeOf = (series) => (series[last] - series[back]) / Math.max(avgRange, 1e-9);
  const ema9Now = ema9[last] ?? closes[last] ?? 0;
  const ema21Now = ema21[last] ?? closes[last] ?? 0;
  const ema50Now = ema50[last] ?? closes[last] ?? 0;
  const slope9 = slopeOf(ema9);
  const slope21 = slopeOf(ema21);
  const slope50 = slopeOf(ema50);
  const stretch = (closes[last] - ema9Now) / Math.max(avgRange, 1e-9);

  let flow = 'Fluxo misto / sem alinhamento claro';
  let flowDirection = 0;
  let healthy = false;

  if (ema9Now > ema21Now && ema21Now > ema50Now && slope9 > 0.02 && slope21 > 0) {
    flow = 'Fluxo de alta saudável (EMA 9 > 21 > 50)';
    flowDirection = 1;
    healthy = true;
  } else if (ema9Now < ema21Now && ema21Now < ema50Now && slope9 < -0.02 && slope21 < 0) {
    flow = 'Fluxo de baixa saudável (EMA 9 < 21 < 50)';
    flowDirection = -1;
    healthy = true;
  }

  if (stretch >= 2.2) {
    flow = 'Afastamento excessivo acima da EMA 9 — risco de correção/exaustão';
  } else if (stretch <= -2.2) {
    flow = 'Afastamento excessivo abaixo da EMA 9 — risco de correção/exaustão';
  }

  return {
    ema9: safePrice(ema9Now),
    ema21: safePrice(ema21Now),
    ema50: safePrice(ema50Now),
    slope9: round(slope9, 2),
    slope21: round(slope21, 2),
    slope50: round(slope50, 2),
    stretch: round(stretch, 2),
    flow,
    flowDirection,
    healthy,
    overextended: Math.abs(stretch) >= 2.2,
  };
}

function clusterLevels(points, tolerance) {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const groups = [];
  for (const point of sorted) {
    let group = groups.find((item) => Math.abs(item.price - point.price) <= tolerance);
    if (!group) {
      group = { prices: [], touches: new Set(), price: point.price };
      groups.push(group);
    }
    group.prices.push(point.price);
    group.touches.add(point.index);
    group.price = mean(group.prices);
  }
  return groups
    .map((group) => ({
      price: round(group.price, 8),
      touches: group.touches.size,
      validated: group.touches.size >= 2,
    }))
    .filter((group) => group.touches >= 2);
}

function readMemoryZones(candles, avgRange, close) {
  const start = Math.max(0, candles.length - 40);
  const tolerance = Math.max(avgRange * 0.22, 1e-9);
  const highs = [];
  const lows = [];
  for (let i = start; i < candles.length; i += 1) {
    highs.push({ index: i, price: candles[i].h });
    lows.push({ index: i, price: candles[i].l });
  }
  const resistances = clusterLevels(highs, tolerance)
    .filter((zone) => zone.price >= close - tolerance)
    .sort((a, b) => a.price - b.price);
  const supports = clusterLevels(lows, tolerance)
    .filter((zone) => zone.price <= close + tolerance)
    .sort((a, b) => b.price - a.price);
  const support = supports[0] || null;
  const resistance = resistances[0] || null;

  return {
    support: support ? support.price : null,
    supportTouches: support ? support.touches : 0,
    supportValidated: Boolean(support?.validated),
    resistance: resistance ? resistance.price : null,
    resistanceTouches: resistance ? resistance.touches : 0,
    resistanceValidated: Boolean(resistance?.validated),
    zones: [...supports, ...resistances]
      .sort((a, b) => Math.abs(a.price - close) - Math.abs(b.price - close))
      .slice(0, 6)
      .map((zone) => ({ price: zone.price, touches: zone.touches, validated: zone.validated })),
  };
}

function readProportion(candles, avgRange, ctx) {
  const window = candles.slice(-Math.min(15, candles.length));
  const last8 = candles.slice(-Math.min(8, candles.length));
  const first = window[0];
  const last = window[window.length - 1];
  const net = last.c - first.o;
  const dominantDirection = net >= 0 ? 1 : -1;
  const path = window.reduce(
    (sum, candle, index) => (index === 0 ? 0 : sum + Math.abs(candle.c - window[index - 1].c)),
    0,
  );
  const displacement = Math.abs(net);
  const efficiency = path > 0 ? displacement / path : 0;
  const impulseBodies = window
    .filter((candle) => direction(candle) === dominantDirection)
    .map(bodyRatio);
  const correctionBodies = window
    .filter((candle) => direction(candle) === -dominantDirection)
    .map(bodyRatio);
  const impulse = mean(impulseBodies);
  const correction = mean(correctionBodies);
  const ratio = correction > 0 ? impulse / correction : impulse > 0 ? 2 : 1;

  // Recuo da última perna: impulso dominante seguido da correção mais recente.
  let cursor = window.length - 1;
  while (cursor >= 0 && direction(window[cursor]) !== dominantDirection) cursor -= 1;
  const impulseEnd = cursor;
  while (cursor >= 0 && direction(window[cursor]) === dominantDirection) cursor -= 1;
  const impulseRun = impulseEnd >= 0 ? window.slice(cursor + 1, impulseEnd + 1) : [];
  const correctionRun = impulseEnd >= 0 ? window.slice(impulseEnd + 1) : [];
  const impulseMove = impulseRun.length
    ? Math.abs(impulseRun[impulseRun.length - 1].c - impulseRun[0].o)
    : 0;
  const correctionMove = correctionRun.reduce((sum, candle) => sum + body(candle), 0);
  const retrace = impulseMove > 0 ? correctionMove / impulseMove : 0;
  const contained = retrace <= 0.5 || correction <= impulse * 0.6;

  const overlaps = [];
  for (let i = 1; i < last8.length; i += 1) {
    const previous = last8[i - 1];
    const current = last8[i];
    const overlap = Math.max(
      0,
      Math.min(previous.h, current.h) - Math.max(previous.l, current.l),
    );
    const denominator = Math.max(Math.min(range(previous), range(current)), 1e-9);
    overlaps.push(overlap / denominator);
  }
  const overlapRatio = overlaps.length
    ? overlaps.filter((value) => value >= 0.6).length / overlaps.length
    : 0;
  const averageOverlap = mean(overlaps);
  const net8 = last8.length
    ? Math.abs(last8[last8.length - 1].c - last8[0].o) / Math.max(avgRange, 1e-9)
    : 0;
  const rangeCompression = mean(last8.map(range)) / Math.max(avgRange, 1e-9);
  // Zona travada só no caso extremo: quase todas as velas sobrepostas, sem
  // deslocamento líquido e com compressão de range real. Sobreposição
  // moderada é registro de ritmo, não trava do conjunto.
  const locked = overlapRatio >= 0.75 && net8 <= 0.7 && rangeCompression <= 0.85;

  const bullBodies = last8.filter((candle) => direction(candle) === 1).length;
  const bearBodies = last8.filter((candle) => direction(candle) === -1).length;
  const directional = bullBodies + bearBodies;
  const bullRatio = directional ? bullBodies / directional : 0.5;
  const upperAverage = mean(last8.map((candle) => upperWick(candle) / range(candle)));
  const lowerAverage = mean(last8.map((candle) => lowerWick(candle) / range(candle)));
  const wickBias = lowerAverage - upperAverage;

  const lastCandle = candles[candles.length - 1];
  const lastBody = bodyRatio(lastCandle);
  const stretch = (lastCandle.c - (ctx?.emaNow ?? lastCandle.c)) / Math.max(avgRange, 1e-9);
  const nearBarrier =
    Math.min(ctx?.distanceToSupport ?? Infinity, ctx?.distanceToResistance ?? Infinity) <= 0.35;
  const recentBodyRatio = mean(last8.slice(-3).map(bodyRatio));
  const previousBodyRatio = mean(last8.slice(-6, -3).map(bodyRatio));
  const bodyShrink =
    previousBodyRatio > 0 && recentBodyRatio < previousBodyRatio * 0.7;
  const longRun = (ctx?.runUp ?? 0) >= 3 || (ctx?.runDown ?? 0) >= 3;
  const climax =
    range(lastCandle) >= avgRange * 1.6 &&
    lastBody < 0.45 &&
    (longRun || Math.abs(stretch) >= 1.2);
  const exhausted =
    climax ||
    (bodyShrink && nearBarrier && Math.abs(stretch) >= 0.8) ||
    (lastBody < 0.3 && Math.abs(stretch) >= 1.8) ||
    (nearBarrier && lastBody < 0.35 && Math.abs(stretch) >= 1.2);

  const pressureLabel =
    bullRatio >= 0.62
      ? 'pressão compradora dominante'
      : bullRatio <= 0.38
        ? 'pressão vendedora dominante'
        : 'pressão equilibrada';
  const wickLabel =
    wickBias >= 0.08
      ? 'pavios inferiores maiores (absorção compradora)'
      : wickBias <= -0.08
        ? 'pavios superiores maiores (rejeição vendedora)'
        : 'pavios equilibrados';

  const label = locked
    ? 'Zona travada / ruído: sobreposição alta sem deslocamento líquido'
    : exhausted
      ? 'Perda de força / exaustão no conjunto recente'
      : contained
        ? 'Impulso saudável com correção contida'
        : 'Correção ampla / perda de força no conjunto';

  return {
    window: window.length,
    impulse: round(impulse, 3),
    correction: round(correction, 3),
    ratio: round(ratio, 2),
    retrace: round(retrace, 2),
    contained,
    efficiency: round(efficiency, 2),
    displacementAtr: round(displacement / Math.max(avgRange, 1e-9), 2),
    overlapRatio: round(overlapRatio, 2),
    averageOverlap: round(averageOverlap, 2),
    locked,
    rangeCompression: round(rangeCompression, 2),
    bullBodies,
    bearBodies,
    bullRatio: round(bullRatio, 2),
    upperWickAverage: round(upperAverage, 2),
    lowerWickAverage: round(lowerAverage, 2),
    wickBias: round(wickBias, 2),
    recentBodyRatio: round(recentBodyRatio, 2),
    previousBodyRatio: round(previousBodyRatio, 2),
    bodyShrink,
    pressureLabel,
    wickLabel,
    exhausted,
    label,
  };
}

function readTrigger(candles, ctx, avgRange, tradeDir) {
  const last = candles[candles.length - 1];
  const previous = candles[candles.length - 2];
  const totalRange = range(last);
  const bodySize = body(last);
  const upper = upperWick(last);
  const lower = lowerWick(last);
  const bodyRatioValue = bodySize / totalRange;
  const upperRatio = upper / totalRange;
  const lowerRatio = lower / totalRange;
  const lastDirection = direction(last);
  const nearSupport = (ctx?.distanceToSupport ?? Infinity) <= 1.0;
  const nearResistance = (ctx?.distanceToResistance ?? Infinity) <= 1.0;
  const nearZone = tradeDir === 1 ? nearSupport : tradeDir === -1 ? nearResistance : nearSupport || nearResistance;
  const barrierAhead =
    lastDirection === 1
      ? (ctx?.distanceToResistance ?? Infinity) <= 0.12
      : lastDirection === -1
        ? (ctx?.distanceToSupport ?? Infinity) <= 0.12
        : false;

  const engulfs =
    previous &&
    lastDirection !== 0 &&
    bodySize > body(previous) * 1.05 &&
    (lastDirection === 1
      ? last.o <= Math.min(previous.o, previous.c) && last.c > Math.max(previous.o, previous.c)
      : last.o >= Math.max(previous.o, previous.c) && last.c < Math.min(previous.o, previous.c));

  let role = 'neutra';
  let roleLabel = 'Neutra/Indecisão';
  let triggerDirection = 0;
  let usable = false;

  if (bodyRatioValue <= 0.25 || lastDirection === 0) {
    role = 'neutra';
    roleLabel = 'Neutra/Indecisão — não usar como gatilho isolado';
    triggerDirection = lastDirection;
    usable = false;
  } else if (engulfs && bodyRatioValue >= 0.45) {
    role = 'engolfo';
    roleLabel = 'Engolfo/Virada';
    triggerDirection = lastDirection;
    usable = true;
  } else if (
    bodyRatioValue >= 0.6 &&
    !barrierAhead &&
    ((lastDirection === 1 && upperRatio <= 0.22) ||
      (lastDirection === -1 && lowerRatio <= 0.22))
  ) {
    role = 'forca';
    roleLabel = 'Continuação/Força';
    triggerDirection = lastDirection;
    usable = true;
  } else if (bodyRatioValue >= 0.6 && barrierAhead) {
    role = 'neutra';
    roleLabel = 'Força contra barreira imediata — sem espaço para continuar';
    triggerDirection = lastDirection;
    usable = false;
  } else if (Math.max(upperRatio, lowerRatio) >= 0.55) {
    role = 'absorcao';
    roleLabel = 'Absorção/Rejeição';
    triggerDirection = lowerRatio > upperRatio ? 1 : -1;
    usable = nearZone || Math.abs((last.c - (ctx?.emaNow ?? last.c)) / Math.max(avgRange, 1e-9)) <= 1.2;
  } else {
    role = 'neutra';
    roleLabel = 'Neutra/Indecisão — corpo sem dominância';
    triggerDirection = lastDirection;
    usable = false;
  }

  const coherent = triggerDirection !== 0 && triggerDirection === tradeDir;

  return {
    range: round(totalRange, 8),
    rangeTotal: round(totalRange, 8),
    body: round(bodySize, 8),
    corpo: round(bodySize, 8),
    upperWick: round(upper, 8),
    pavioSuperior: round(upper, 8),
    lowerWick: round(lower, 8),
    pavioInferior: round(lower, 8),
    bodyRatio: round(bodyRatioValue, 2),
    upperRatio: round(upperRatio, 2),
    lowerRatio: round(lowerRatio, 2),
    proporcaoCorpo: round(bodyRatioValue, 2),
    proporcaoPavioSup: round(upperRatio, 2),
    proporcaoPavioInf: round(lowerRatio, 2),
    role,
    roleLabel,
    direction: triggerDirection,
    coherent,
    usable,
    nearZone,
    barrierAhead,
    anatomy: {
      proporcaoCorpo: round(bodyRatioValue, 2),
      proporcaoPavioSup: round(upperRatio, 2),
      proporcaoPavioInf: round(lowerRatio, 2),
      proporcaoPavioSuperior: round(upperRatio, 2),
      proporcaoPavioInferior: round(lowerRatio, 2),
    },
  };
}

function confluencePoints({ structure, ema, memory, proportion, trigger, tradeDir, bankEntry, ctx }) {
  const nearSupport = (ctx?.distanceToSupport ?? Infinity) <= 0.9;
  const nearResistance = (ctx?.distanceToResistance ?? Infinity) <= 0.9;
  const memoryAligned =
    tradeDir === 1
      ? nearSupport && memory.supportValidated
      : tradeDir === -1
        ? nearResistance && memory.resistanceValidated
        : false;

  let macro = 0;
  if (tradeDir === 0) {
    macro = structure.key === 'range' ? 18 : 24;
  } else if (structure.direction === tradeDir) {
    macro = 30;
  } else if (memoryAligned) {
    macro = 26;
  } else if (structure.key === 'range') {
    macro = nearSupport || nearResistance ? 22 : 16;
  } else if (structure.direction === 0) {
    macro = 14;
  } else {
    macro = 8;
  }
  if (ema.flowDirection === tradeDir && ema.healthy && !ema.overextended) {
    macro = Math.min(30, macro + 2);
  }
  if (proportion.locked) macro = Math.min(macro, 10);

  let proportionPoints = 0;
  if (proportion.locked) {
    proportionPoints = 0;
  } else if (proportion.exhausted) {
    proportionPoints = 0;
  } else if (proportion.contained && proportion.ratio >= 1.1) {
    proportionPoints = 25;
  } else if (proportion.contained) {
    proportionPoints = 20;
  } else if (proportion.efficiency >= 0.3) {
    proportionPoints = 15;
  } else {
    proportionPoints = 8;
  }
  if (tradeDir === 1 && proportion.bullRatio >= 0.6) {
    proportionPoints = Math.min(25, proportionPoints + 2);
  }
  if (tradeDir === -1 && proportion.bullRatio <= 0.4) {
    proportionPoints = Math.min(25, proportionPoints + 2);
  }

  let anatomy = 0;
  if (trigger.role === 'neutra') {
    anatomy = trigger.bodyRatio <= 0.25 ? 4 : 8;
  } else if (trigger.direction === tradeDir) {
    anatomy = 25;
  } else if (trigger.direction === 0) {
    anatomy = 10;
  } else {
    anatomy = 0;
  }
  if (trigger.role === 'absorcao' && memoryAligned) anatomy = 25;

  const historical = bankEntry
    ? clamp(Math.round(((Number(bankEntry.score) || 50) / 100) * 20), 0, 20)
    : 10;

  const score = clamp(Math.round(macro + proportionPoints + anatomy + historical), 0, 100);
  return {
    macro,
    proportion: proportionPoints,
    anatomy,
    historical,
    score,
  };
}

function chooseExpiration({ structure, proportion, trigger, score, strategyKey }) {
  if (proportion.locked) {
    return { candles: 1, basis: 'zona travada: aguardar o próximo fechamento com deslocamento' };
  }
  if (trigger.role === 'absorcao' || trigger.role === 'neutra' || proportion.exhausted) {
    return { candles: 1, basis: 'reação/absorção: o retorno acontece no fechamento da vela de gatilho' };
  }
  if (trigger.role === 'engolfo') {
    return { candles: 2, basis: 'engolfo de virada: confirmação no fechamento da vela seguinte' };
  }
  if (
    trigger.role === 'forca' &&
    structure.direction !== 0 &&
    structure.direction === trigger.direction &&
    proportion.efficiency >= 0.5 &&
    score >= STRONG_CONFLUENCE_SCORE
  ) {
    return { candles: 3, basis: 'força alinhada com alta eficiência: fôlego de 3 velas para o trajeto' };
  }
  if (REACTION_STRATEGIES.has(strategyKey) && trigger.role !== 'forca') {
    return { candles: 1, basis: 'estratégia de reação: expiração no primeiro fechamento' };
  }
  return { candles: 2, basis: 'continuidade: 2 velas para percorrer o trajeto sem expirar no meio' };
}

/**
 * Lê o conjunto de velas e devolve diagnóstico estruturado + score 0–100.
 * `tradeDir` é a direção candidata (1 CALL, -1 PUT, 0 diagnóstico neutro).
 * `bankEntry` é a amostra histórica da estratégia vencedora, quando existir.
 */
export function analyzeCandleSet(candles, ctx, options = {}) {
  if (!Array.isArray(candles) || candles.length < 12) {
    return {
      available: false,
      diagnosis: 'Aguardando velas',
      score: 0,
      verdict: 'BLOQUEADO',
      blocked: true,
      blockReasons: ['velas insuficientes para ler o conjunto'],
      expirationCandles: 1,
      expirationBasis: 'sem leitura suficiente',
      justification: 'Conjunto de velas ainda sem amostra mínima para diagnóstico.',
      justificationLines: ['Conjunto de velas ainda sem amostra mínima para diagnóstico.'],
    };
  }

  const avgRange = Math.max(ctx?.avgRange ?? mean(candles.slice(-10).map(range)), 1e-9);
  const tradeDir = options.tradeDir === 1 || options.tradeDir === -1 ? options.tradeDir : 0;
  // A estratégia vencedora já validou o padrão estrutural próprio quando o
  // motor chama o conjunto com `strategyValidated: true`. Nesse caso as
  // leituras limítrofes de corpo/exaustão/estrutura viram aviso, não trava.
  const strategyValidated = Boolean(options.strategyValidated);
  const structure = readStructure(candles, ctx, avgRange);
  const ema = readEmaFlow(candles, avgRange);
  const memory = readMemoryZones(candles, avgRange, candles[candles.length - 1].c);
  const proportion = readProportion(candles, avgRange, ctx);
  const trigger = readTrigger(candles, ctx, avgRange, tradeDir);
  const points = confluencePoints({
    structure,
    ema,
    memory,
    proportion,
    trigger,
    tradeDir,
    bankEntry: options.bankEntry || null,
    ctx,
  });

  const diagnosis = proportion.locked
    ? 'Travado'
    : proportion.exhausted
      ? 'Exaustão'
      : structure.label;

  const blockReasons = [];
  // Avisos registrados: leitura limítrofe que não reprova o sinal quando a
  // estratégia vencedora já fechou o padrão dela. Aparecem no card como
  // diagnóstico, sem duplicar a trava que a própria estratégia já cobrou.
  const softAlerts = [];
  const borderline = (text) => (strategyValidated ? softAlerts : blockReasons).push(text);
  // Zona travada real (sobreposição alta de verdade) continua barrando mesmo
  // com a estratégia validada; travamento de fronteira vira registro.
  if (proportion.locked) {
    const lockedCritical = proportion.overlapRatio >= 0.75 && proportion.rangeCompression <= 0.85;
    const lockedText = `ZONA TRAVADA / RUÍDO: ${pct(
      proportion.overlapRatio,
    )} das últimas 8 velas sobrepostas sem deslocamento líquido`;
    if (lockedCritical) blockReasons.push(lockedText);
    else softAlerts.push(`${lockedText} — registro`);
  }
  // Gatilho neutro só trava no caso crítico (corpo quase nulo). Entre 0,15 e
  // 0,25 de corpo a vela sem dominância é registro, não reprovação.
  // Gatilho neutro só trava com vela praticamente sem corpo (mercado morto).
  // Corpo pequeno mas com movimento real é registro informativo.
  if (tradeDir && trigger.role === 'neutra' && trigger.bodyRatio <= 0.08) {
    blockReasons.push('vela de gatilho sem corpo real — mercado parado, sem gatilho');
  } else if (tradeDir && trigger.role === 'neutra') {
    softAlerts.push(
      `vela de gatilho neutra de fronteira (corpo ${pct(trigger.bodyRatio)}) — registro`,
    );
  } else if (tradeDir && !trigger.usable) {
    borderline(`vela de gatilho sem dominância (${trigger.roleLabel}) — registro`);
  }
  // Zona validada de retomada (memória com 2+ toques): gatilho/estrutura no
  // sentido contrário é retomada, não conflito.
  const memoryAlignedToDir =
    tradeDir === 1
      ? (ctx?.distanceToSupport ?? Infinity) <= 0.9 && memory.supportValidated
      : tradeDir === -1
        ? (ctx?.distanceToResistance ?? Infinity) <= 0.9 && memory.resistanceValidated
        : false;
  if (tradeDir && trigger.direction && trigger.direction !== tradeDir) {
    const strongOpposite =
      (trigger.role === 'forca' || trigger.role === 'engolfo') && trigger.bodyRatio >= 0.6;
    if (memoryAlignedToDir) {
      softAlerts.push(
        `gatilho contra a direção (${trigger.roleLabel}) coberto por zona validada de retomada`,
      );
    } else if (strongOpposite) {
      // Gatilho forte totalmente contra, sem zona sólida, continua trava real.
      blockReasons.push(
        `anatomia da vela de gatilho (${trigger.roleLabel}) contra a direção ${tradeDir === 1 ? 'CALL' : 'PUT'}`,
      );
    } else {
      softAlerts.push(
        `anatomia da vela de gatilho (${trigger.roleLabel}) contra a direção ${
          tradeDir === 1 ? 'CALL' : 'PUT'
        }, sem corpo dominante — registro`,
      );
    }
  }
  if (tradeDir && structure.direction !== 0 && structure.direction !== tradeDir && !memoryAlignedToDir) {
    const structureText = `estrutura do conjunto (${structure.label}) contra a direção ${
      tradeDir === 1 ? 'CALL' : 'PUT'
    } sem zona validada de retomada`;
    // Estratégias de reação operam contra a estrutura por definição. Só a
    // continuação contra estrutura totalmente invertida e com clareza máxima
    // trava; nos demais casos é registro.
    const continuationKeys = [
      'pullback',
      'emaPullback',
      'flow',
      'microBreak',
      'impulseEngulf',
    ];
    const continuation = continuationKeys.includes(String(options.strategyKey || ''));
    if (continuation && structure.clarity >= 90) blockReasons.push(structureText);
    else softAlerts.push(`${structureText} — registro`);
  }
  if (tradeDir && proportion.exhausted) {
    borderline(
      `exaustão no conjunto (${proportion.label.toLowerCase()}) — registro, sem força extra para sustentar até o fechamento`,
    );
  }
  if (tradeDir && ema.overextended) {
    borderline(
      `preço esticado ${Math.abs(ema.stretch)} ATR da EMA 9 — registro de risco de correção`,
    );
  }
  if (tradeDir && proportion.bodyShrink && proportion.recentBodyRatio < 0.25) {
    borderline(
      `perda de força relevante: corpos recentes ${pct(proportion.recentBodyRatio)} vs ${pct(
        proportion.previousBodyRatio,
      )} anteriores — registro`,
    );
  }
  const scoreFloor = strategyValidated
    ? MIN_CONFLUENCE_SCORE - VALIDATED_SCORE_TOLERANCE
    : MIN_CONFLUENCE_SCORE;
  if (points.score < 40) {
    // Só conjunto realmente fraco trava. Abaixo do piso mas com estrutura
    // viva é registro: a estratégia vencedora já cumpriu os critérios dela.
    blockReasons.push(
      `score de confluência ${points.score}/100 abaixo do mínimo de 40`,
    );
  } else if (points.score < scoreFloor) {
    softAlerts.push(
      `score de confluência ${points.score}/100 abaixo do piso de ${scoreFloor} — registro`,
    );
  } else if (points.score < MIN_CONFLUENCE_SCORE) {
    softAlerts.push(
      `score de confluência ${points.score}/100 no limite do piso de ${MIN_CONFLUENCE_SCORE} com a estratégia já validada — registro`,
    );
  }

  const blocked = blockReasons.length > 0;
  const verdict = blocked
    ? 'BLOQUEADO'
    : tradeDir === 1
      ? 'CALL'
      : tradeDir === -1
        ? 'PUT'
        : 'BLOQUEADO';
  const expiration = chooseExpiration({
    structure,
    proportion,
    trigger,
    score: points.score,
    strategyKey: options.strategyKey || '',
  });

  const supportText = memory.supportValidated
    ? `suporte validado em ${memory.support} (${memory.supportTouches} toques)`
    : memory.support
      ? `suporte frágil em ${memory.support} (${memory.supportTouches} toque)`
      : 'sem suporte validado próximo';
  const resistanceText = memory.resistanceValidated
    ? `resistência validada em ${memory.resistance} (${memory.resistanceTouches} toques)`
    : memory.resistance
      ? `resistência frágil em ${memory.resistance} (${memory.resistanceTouches} toque)`
      : 'sem resistência validada próxima';

  const proportionLabel = `${proportion.label} · corpo médio impulso ${round(
    proportion.impulse * 100,
  )}% vs correção ${round(proportion.correction * 100)}% · eficiência ${pct(
    proportion.efficiency,
  )} · deslocamento ${proportion.displacementAtr} ATR · sobreposição ${pct(
    proportion.overlapRatio,
  )} · ${proportion.pressureLabel} · ${proportion.wickLabel}`;
  const memoryLabel = `${supportText} · ${resistanceText}`;
  const triggerLabel = `${trigger.roleLabel} · corpo ${pct(trigger.bodyRatio)} · pavio superior ${pct(
    trigger.upperRatio,
  )} · pavio inferior ${pct(trigger.lowerRatio)}`;

  const justificationLines = [
    `Conjunto: ${diagnosis}${
      diagnosis === structure.label ? '' : ` (${structure.label})`
    }; ${ema.flow}; ${proportion.pressureLabel}.`,
    `Proporção: ${proportion.label}; eficiência ${pct(proportion.efficiency)}; deslocamento ${
      proportion.displacementAtr
    } ATR; sobreposição ${pct(proportion.overlapRatio)}; ${memoryLabel}.`,
    `Gatilho: ${triggerLabel}; score ${points.score}/100; expiração sugerida ${expiration.candles} ${
      expiration.candles === 1 ? 'vela' : 'velas'
    }; risco filtrado: ${blockReasons[0] || 'nenhum bloqueio do conjunto'}${
      softAlerts.length ? `; avisos registrados: ${softAlerts.join(' · ')}` : ''
    }.`,
  ];

  return {
    available: true,
    diagnosis,
    structure,
    ema,
    memory,
    proportion,
    trigger,
    components: points,
    score: points.score,
    verdict,
    blocked,
    blockReasons,
    softAlerts,
    expirationCandles: expiration.candles,
    expirationBasis: expiration.basis,
    proportionLabel,
    memoryLabel,
    triggerLabel,
    justification: justificationLines.join(' '),
    justificationLines,
    window: {
      macro: Math.min(candles.length, 50),
      proportion: proportion.window,
      trigger: 'última vela fechada',
    },
    tradeDir,
  };
}
