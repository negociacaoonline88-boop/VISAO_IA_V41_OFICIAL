// Leitura vela a vela (price action) e filtros de trader profissional.
// Camada adicional ao motor: NÃO substitui as 3 estratégias nem a simulação;
// ela exige consenso unânime antes de liberar um sinal.
//
// Cada leitura complementar (pullback, rejeição e continuidade) devolve uma
// DIREÇÃO de operação. O consenso só passa quando a leitura específica da
// estratégia vencedora confirma a mesma direção e nenhuma leitura contrária
// relevante aparece. O plano de entrada é derivado dessa mesma leitura, para
// que direção e ponto exato de entrada sejam decididos pela mesma evidência.

import {
  body,
  bodyRatio,
  clamp,
  direction,
  lowerWick,
  mean,
  range,
  upperWick,
  wickRatio,
} from './candles.js';
import { OBJECTIVE_KEYS, requiredSpaceForWindow } from './strategies.js';

function detectPullback(candles, ctx) {
  const n = candles.length;
  const trendDir = ctx?.trendDir ?? 0;
  if (!trendDir) {
    return { active: false, direction: 0, quality: 0, reason: 'sem tendência dominante para pullback' };
  }

  const last = candles[n - 1];
  const corrections = [];
  for (let i = n - 2; i >= Math.max(0, n - 4); i -= 1) {
    if (direction(candles[i]) === -trendDir) corrections.unshift(candles[i]);
    else break;
  }
  if (!corrections.length) {
    return { active: false, direction: 0, quality: 0, reason: 'sem recuo contra a tendência' };
  }

  const confirmLevel =
    trendDir === 1
      ? Math.max(...corrections.map((c) => c.h))
      : Math.min(...corrections.map((c) => c.l));
  const confirmed =
    trendDir === 1
      ? direction(last) === 1 && last.c > confirmLevel
      : direction(last) === -1 && last.c < confirmLevel;

  const correctionBody = mean(corrections.map(bodyRatio));
  const impulse = candles
    .slice(Math.max(0, n - 2 - corrections.length - 4), n - 1 - corrections.length)
    .filter((c) => direction(c) === trendDir);
  const impulseBody = Math.max(mean(impulse.map(bodyRatio)), 0.2);
  const contained = correctionBody < impulseBody * 0.92;
  const quality = clamp(
    Math.round((1 - correctionBody / Math.max(impulseBody, 0.01)) * 55 + (confirmed ? 45 : 0)),
    0,
    100,
  );
  const active = contained && confirmed && quality >= 45;

  return {
    active,
    direction: active ? trendDir : 0,
    quality,
    reason: active
      ? `pullback contido na tendência de ${trendDir === 1 ? 'alta' : 'baixa'} com retomada confirmada`
      : !confirmed
        ? 'recuo ainda sem vela de retomada confirmada'
        : 'corpo do recuo grande demais para pullback confiável',
  };
}

function detectRejection(candles, ctx) {
  const last = candles[candles.length - 1];
  const lower = wickRatio(last, 'down');
  const upper = wickRatio(last, 'up');
  const nearSupport = (ctx?.distanceToSupport ?? Infinity) <= 0.95;
  const nearResistance = (ctx?.distanceToResistance ?? Infinity) <= 0.95;
  const prev = candles[candles.length - 2];
  // A vela de reversão pode rejeitar por pavio OU fechar engolfando a vela
  // anterior contra a zona — as duas são a mesma confirmação.
  const buyEngulf =
    prev && direction(last) === 1 && last.c > Math.max(prev.o, prev.c) && body(last) > body(prev) * 0.9;
  const sellEngulf =
    prev && direction(last) === -1 && last.c < Math.min(prev.o, prev.c) && body(last) > body(prev) * 0.9;
  const buy = nearSupport && ((lower >= 0.3 && lower > upper) || buyEngulf);
  const sell = nearResistance && ((upper >= 0.3 && upper > lower) || sellEngulf);

  if (buy && !sell) {
    return {
      active: true,
      direction: 1,
      quality: Math.round(Math.max(lower * 100, buyEngulf ? 70 : 0)),
      reason: buyEngulf
        ? 'engolfo de reação no suporte'
        : 'rejeição no suporte com pavio inferior dominante',
    };
  }
  if (sell && !buy) {
    return {
      active: true,
      direction: -1,
      quality: Math.round(Math.max(upper * 100, sellEngulf ? 70 : 0)),
      reason: sellEngulf
        ? 'engolfo de reação na resistência'
        : 'rejeição na resistência com pavio superior dominante',
    };
  }
  return {
    active: false,
    direction: 0,
    quality: Math.round(Math.max(lower, upper) * 100),
    reason: 'sem rejeição clara em zona relevante',
  };
}

// Retração/rejeição em zona institucional e cerco curto: testa máxima ou
// mínima recente (ou muralha) e exige defesa na vela. Corpo cheio rompendo a
// zona invalida a leitura.
function detectInstitutional(candles, ctx) {
  const n = candles.length;
  if (n < 18) {
    return { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' };
  }
  const avg = Math.max(ctx?.avgRange ?? range(candles[n - 1]), 1e-9);
  const last = candles[n - 1];
  const local = candles.slice(-11, -1);
  const nearestTo = (levels) =>
    levels.reduce(
      (best, price) => (Math.abs(last.c - price) < Math.abs(last.c - best) ? price : best),
      levels[0],
    );
  const upZone = nearestTo([Math.max(...local.map((c) => c.h)), ctx?.resistance].filter(Number.isFinite));
  const downZone = nearestTo([Math.min(...local.map((c) => c.l)), ctx?.support].filter(Number.isFinite));
  const upTouch = last.h >= upZone - avg * 0.05 && last.c <= upZone + avg * 0.1;
  const downTouch = last.l <= downZone + avg * 0.05 && last.c >= downZone - avg * 0.1;
  const upBreak = direction(last) === 1 && last.c > upZone + avg * 0.1 && bodyRatio(last) >= 0.6;
  const downBreak = direction(last) === -1 && last.c < downZone - avg * 0.1 && bodyRatio(last) >= 0.6;
  const upWick = wickRatio(last, 'up');
  const downWick = wickRatio(last, 'down');
  const upDefense = upWick >= 0.3 || last.c <= upZone - avg * 0.05;
  const downDefense = downWick >= 0.3 || last.c >= downZone + avg * 0.05;
  const shortOk = upTouch && !upBreak && upDefense;
  const longOk = downTouch && !downBreak && downDefense;

  if (shortOk && (!longOk || upWick >= downWick)) {
    return {
      active: true,
      direction: -1,
      quality: Math.round(Math.max(upWick * 100, 65)),
      reason: 'defesa da zona de topo com rejeição/fechamento de volta',
    };
  }
  if (longOk) {
    return {
      active: true,
      direction: 1,
      quality: Math.round(Math.max(downWick * 100, 65)),
      reason: 'defesa da zona de fundo com rejeição/fechamento de volta',
    };
  }
  return {
    active: false,
    direction: 0,
    quality: 0,
    reason: upBreak || downBreak ? 'zona rompida com corpo cheio' : 'zona sem prova de defesa',
  };
}

// Exaustão estrutural com amplitude real: pavio contrário ≥ 1,3× o corpo,
// fechamento contra o esticamento e range acima da média das 10 anteriores.
function detectStructural(candles, ctx) {
  const n = candles.length;
  if (n < 16) {
    return { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' };
  }
  const avg = Math.max(ctx?.avgRange ?? range(candles[n - 1]), 1e-9);
  const last = candles[n - 1];
  const stretch = (last.c - (ctx?.emaNow ?? last.c)) / avg;
  const moveDir =
    (ctx?.runUp ?? 0) >= 3
      ? 1
      : (ctx?.runDown ?? 0) >= 3
        ? -1
        : stretch >= 1.35
          ? 1
          : stretch <= -1.35
            ? -1
            : 0;
  if (!moveDir) {
    return { active: false, direction: 0, quality: 0, reason: 'sem movimento esticado' };
  }
  const avgPrevRange = mean(candles.slice(-11, -1).map(range));
  const oppWick = moveDir === 1 ? upperWick(last) : lowerWick(last);
  const bodySize = body(last);
  const wickDominant = oppWick > 0 && oppWick >= bodySize * 1.25;
  const realAmplitude = range(last) > avgPrevRange;
  const closesAgainst = direction(last) === -moveDir;
  const active = wickDominant && closesAgainst && realAmplitude;

  return {
    active,
    direction: active ? -moveDir : 0,
    quality: active
      ? clamp(
          Math.round(
            50 +
              Math.min(1, oppWick / Math.max(bodySize, avg * 0.05)) * 30 +
              (realAmplitude ? 20 : 0),
          ),
          0,
          100,
        )
      : 0,
    reason: active
      ? 'exaustão com pavio contrário dominante, fechamento contra e amplitude real'
      : !realAmplitude
        ? 'amplitude abaixo da média das últimas velas'
        : !wickDominant
          ? 'pavio contrário não supera 1,3x o corpo'
          : 'fechamento não confirma a rejeição',
  };
}

// Engolfo de confirmação com contexto: anterior contrária, corpo anterior
// engolido, sem estar preso, estourado fora das bandas ou contra muralha.
function detectEngulfContext(candles, ctx) {
  const n = candles.length;
  if (n < 14) {
    return { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' };
  }
  const avg = Math.max(ctx?.avgRange ?? range(candles[n - 1]), 1e-9);
  const prev = candles[n - 2];
  const last = candles[n - 1];
  const dir = direction(last);
  if (!dir) {
    return { active: false, direction: 0, quality: 0, reason: 'vela sem corpo direcional' };
  }
  const prevHigh = Math.max(prev.o, prev.c);
  const prevLow = Math.min(prev.o, prev.c);
  const prevOpposite = direction(prev) === -dir;
  const engulfs =
    dir === 1
      ? last.o <= prevLow && last.c > prevHigh
      : last.o >= prevHigh && last.c < prevLow;
  const upperBand = (ctx?.emaNow ?? last.c) + avg * 2.2;
  const lowerBand = (ctx?.emaNow ?? last.c) - avg * 2.2;
  const outsideBand = last.c > upperBand || last.c < lowerBand;
  const bandReaction = prev.h >= upperBand || prev.l <= lowerBand;
  const dirty = bodyRatio(last) < 0.5 || range(last) < avg * 0.8;
  const wallAhead =
    dir === 1
      ? (ctx?.distanceToResistance ?? Infinity) <= 0.35
      : (ctx?.distanceToSupport ?? Infinity) <= 0.35;
  const nearZone =
    dir === 1
      ? (ctx?.distanceToSupport ?? Infinity) <= 0.9
      : (ctx?.distanceToResistance ?? Infinity) <= 0.9;
  const context = nearZone || ctx?.trendDir === dir || (bandReaction && !outsideBand);
  const active =
    prevOpposite && engulfs && body(last) > body(prev) && context && !outsideBand && !dirty && !wallAhead;

  return {
    active,
    direction: active ? dir : 0,
    quality: active ? clamp(Math.round(bodyRatio(last) * 100), 0, 100) : 0,
    reason: active
      ? `engolfo ${dir === 1 ? 'de alta' : 'de baixa'} confirmando estrutura/banda`
      : !prevOpposite
        ? 'vela anterior não é contrária à operação'
        : !engulfs
          ? 'engolfo não cobre todo o corpo anterior'
          : wallAhead
            ? 'engolfo contra muralha imediata'
            : !context
              ? 'engolfo sem contexto de estrutura/banda'
              : 'engolfo preso ou estourado fora das bandas',
  };
}

function detectContinuity(candles) {
  const last4 = candles.slice(-4);
  const dirs = last4.map(direction);
  const bullish = dirs.filter((d) => d === 1).length;
  const bearish = dirs.filter((d) => d === -1).length;
  const sign = bullish >= 3 && bullish > bearish ? 1 : bearish >= 3 && bearish > bullish ? -1 : 0;
  const bodies = mean(last4.map(bodyRatio));
  const counterWick = mean(
    last4.map((c) => (sign === 1 ? wickRatio(c, 'up') : sign === -1 ? wickRatio(c, 'down') : 0)),
  );
  const active = sign !== 0 && bodies >= 0.55 && counterWick <= 0.35;
  const quality = clamp(Math.round(bodies * 70 + (1 - counterWick) * 30), 0, 100);

  return {
    active,
    direction: active ? sign : 0,
    quality,
    reason: active
      ? `continuidade limpa de ${sign === 1 ? 'alta' : 'baixa'} com corpos dominantes`
      : sign === 0
        ? 'sem sequência limpa de 3 velas na mesma direção'
        : 'pavio contrário ou corpo curto demais para continuidade',
  };
}

function buildEntryPlans(ctx, last) {
  const avg = Math.max(ctx?.avgRange ?? range(last), 1e-9);
  const close = last.c;
  const support = Number.isFinite(ctx?.support) ? ctx.support : close - avg;
  const resistance = Number.isFinite(ctx?.resistance) ? ctx.resistance : close + avg;
  const buyZone = Math.max(support, close - avg * 0.45);
  const sellZone = Math.min(resistance, close + avg * 0.45);

  return {
    1: {
      mode: 'zone',
      zone: buyZone,
      price: buyZone,
      basis: 'retração/rejeição abaixo do fechamento',
    },
    [-1]: {
      mode: 'zone',
      zone: sellZone,
      price: sellZone,
      basis: 'retração/rejeição acima do fechamento',
    },
  };
}

/** Plano de entrada exato exigido pela estratégia vencedora. */
export function entryPlanForStrategy(strategyKey, tradeDir, ctx, priceAction) {
  const close = ctx?.last?.c ?? priceAction?.lastClose ?? 0;
  if (strategyKey === 'flow') {
    return {
      mode: 'market',
      zone: null,
      price: close,
      basis: 'continuidade no fechamento, sem esperar recuo',
    };
  }
  // Pullback na EMA dupla espera o retorno à média que originou a leitura.
  if (strategyKey === 'emaPullback') {
    const zone = Number.isFinite(ctx?.emaNow) ? ctx.emaNow : close;
    return { mode: 'zone', zone, price: zone, basis: 'retração na EMA 9 do pullback' };
  }
  // Estratégias confirmadas pela própria vela fecham a mercado; as que
  // dependem de retração/rejeição esperam o toque na zona exata.
  const marketBasis = {
    structural: 'fechamento da vela de exaustão confirmada',
    engulf: 'fechamento do engolfo de confirmação',
    rsiExtreme: 'fechamento do extremo de RSI confirmado',
    bollinger: 'fechamento da reversão na banda',
    pinbar: 'fechamento do pin bar de exaustão',
    impulseEngulf: 'fechamento do engolfo de impulso',
    microBreak: 'fechamento do rompimento de micro-estrutura',
  };
  if (marketBasis[strategyKey]) {
    return { mode: 'market', zone: null, price: close, basis: marketBasis[strategyKey] };
  }
  const plan = priceAction?.entryPlans?.[tradeDir];
  if (!plan) {
    return { mode: 'market', zone: null, price: close, basis: 'fechamento do cenário' };
  }
  const zoneBasis = {
    pullback: 'retração do pullback confirmado',
    institutional: 'retração na zona de origem do deslocamento',
  };
  return {
    ...plan,
    basis: zoneBasis[strategyKey] || 'rejeição no ponto relevante da zona',
  };
}

export function analyzePriceAction(candles, ctx) {
  const n = Array.isArray(candles) ? candles.length : 0;
  if (n < 12) {
    return {
      direction: 0,
      strength: 0,
      exhaustion: false,
      falseBreakout: false,
      dirty: true,
      clarity: 0,
      flips: 0,
      avgBody: 0,
      lastBodyRatio: 0,
      lastUpper: 0,
      lastLower: 0,
      stretch: 0,
      lastClose: 0,
      setups: {
        pullback: { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' },
        rejection: { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' },
        continuity: { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' },
        institutional: { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' },
        structural: { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' },
        engulf: { active: false, direction: 0, quality: 0, reason: 'velas insuficientes' },
      },
      entryPlans: null,
      reasons: ['velas insuficientes para ler price action'],
    };
  }

  const last3 = candles.slice(-3);
  const last6 = candles.slice(-6);
  const last = candles[n - 1];

  const dirs3 = last3.map(direction);
  const bullish = dirs3.filter((d) => d === 1).length;
  const bearish = dirs3.filter((d) => d === -1).length;
  const lastBodyRatio = bodyRatio(last);
  const lastDir = direction(last);
  let dir = 0;
  if (bullish >= 2 && bullish > bearish) dir = 1;
  else if (bearish >= 2 && bearish > bullish) dir = -1;
  else dir = 0;
  // A vela de confirmação manda na leitura vela a vela: um pullback pode ter
  // duas correções contra a tendência e fechar com uma retomada forte. Sem
  // isso, a leitura ficaria presa no passado e bloquearia a própria retomada.
  if (
    lastDir !== 0 &&
    lastDir === ctx?.trendDir &&
    (ctx?.trendStrength ?? 0) >= 0.25 &&
    (lastBodyRatio >= 0.3 || dir === 0)
  ) {
    dir = lastDir;
  }

  const avgBody = mean(last3.map(bodyRatio));
  const strength = clamp(
    avgBody * 0.6 + Math.min(1, Math.abs(ctx?.slopeNorm ?? 0) / 0.55) * 0.4,
    0,
    1,
  );

  const lastUpper = wickRatio(last, 'up');
  const lastLower = wickRatio(last, 'down');
  const exhaustion = lastBodyRatio < 0.38 && (lastUpper > 0.42 || lastLower > 0.42);

  const prior = candles.slice(-9, -1);
  const priorHigh = prior.length ? Math.max(...prior.map((c) => c.h)) : last.h;
  const priorLow = prior.length ? Math.min(...prior.map((c) => c.l)) : last.l;
  const falseBreakout =
    (last.h > priorHigh && last.c < priorHigh) || (last.l < priorLow && last.c > priorLow);

  const dirs6 = last6.map(direction);
  let flips = 0;
  for (let i = 1; i < dirs6.length; i += 1) {
    if (dirs6[i] !== 0 && dirs6[i - 1] !== 0 && dirs6[i] !== dirs6[i - 1]) flips += 1;
  }
  // Sujeira só com alternância total das 6 velas: leitura mista normal é
  // registro, não bloqueio.
  const dirty = flips >= 5;

  const setups = {
    pullback: detectPullback(candles, ctx),
    rejection: detectRejection(candles, ctx),
    continuity: detectContinuity(candles),
    institutional: detectInstitutional(candles, ctx),
    structural: detectStructural(candles, ctx),
    engulf: detectEngulfContext(candles, ctx),
  };

  // A última vela pode ser a confirmação de um setup (retomada do pullback,
  // rejeição na zona ou continuidade). Se ela confirma e nenhuma leitura
  // ativa aponta para o lado oposto, ela define o viés vela a vela.
  const activeSetups = Object.values(setups).filter((s) => s.active && s.direction);
  const lastAligned = activeSetups.filter((s) => s.direction === lastDir);
  const lastOpposed = activeSetups.filter((s) => s.direction === -lastDir);
  // A vela que rompe a estrutura (exaustão) ou engolfa com contexto é a
  // própria leitura vela a vela, mesmo que as 3 velas anteriores apontem para
  // o outro lado — é esse o momento em que o viés vira.
  // A vela decisiva manda na leitura: rejeição forte (pin bar) ou impulso com
  // corpo dominante definem o viés do fechamento, como o rompimento/engolfo.
  const lastSize = range(last);
  const wickRead = Math.max(lastUpper, lastLower) >= 0.45 && body(last) / lastSize <= 0.4;
  const impulseRead = lastBodyRatio >= 0.6 && lastSize >= (ctx?.avgRange ?? lastSize) * 0.8;
  const reversalRead =
    (setups.structural?.active && setups.structural.direction === lastDir) ||
    (setups.engulf?.active && setups.engulf.direction === lastDir) ||
    ((wickRead || impulseRead) && lastDir !== 0);
  if (lastDir !== 0 && (lastAligned.length || reversalRead) && (!lastOpposed.length || reversalRead)) {
    dir = lastDir;
  }

  const avgRange = Math.max(ctx?.avgRange ?? range(last), 1e-9);
  const stretch = (last.c - (ctx?.emaNow ?? last.c)) / avgRange;
  const entryPlans = buildEntryPlans(ctx, last);

  const clarity = clamp(
    Math.round(
      avgBody * 40 +
        Math.min(1, Math.abs(ctx?.slopeNorm ?? 0) / 0.55) * 30 +
        (exhaustion ? 0 : 15) +
        (falseBreakout ? 0 : 15) -
        (dirty ? 10 : 0),
    ),
    0,
    100,
  );

  return {
    direction: dir,
    strength: Math.round(strength * 100) / 100,
    exhaustion,
    falseBreakout,
    dirty,
    clarity,
    flips,
    avgBody: Math.round(avgBody * 100),
    lastBodyRatio: Math.round(lastBodyRatio * 100),
    lastUpper: Math.round(lastUpper * 100),
    lastLower: Math.round(lastLower * 100),
    stretch: Math.round(stretch * 100) / 100,
    lastClose: last.c,
    setups,
    entryPlans,
  };
}

export function trendAgrees(ctx, strategyKey, tradeDir) {
  if (!ctx || ctx.trendDir === 0) return true;
  if (['reversal', 'rsiExtreme', 'bollinger', 'pinbar'].includes(strategyKey)) {
    if (ctx.trendDir === tradeDir) return false;
    return true;
  }
  return ctx.trendDir === tradeDir;
}

// Combinação severidade × relevância que trava a operação.
const BLOCK_LEVEL = 0.55;

/**
 * Filtro de trader profissional com rigidez proporcional à relevância.
 *
 * Cada critério devolve três leituras:
 *  - severity: o quanto a condição está de fato violada neste cenário (0–1);
 *  - relevance: o quanto esse critério pesa NESTA operação (0–1);
 *  - hard: armadilha real (mercado sujo, falso rompimento, entrada errada),
 *    que nunca é flexibilizada.
 *
 * O sinal só trava quando severity × relevance atinge BLOCK_LEVEL ou quando um
 * critério hard é violado. Regra que não se aplica àquele cenário (relevância
 * baixa) é registrada, mas não vira exigência artificial de AGUARDAR.
 */
export function professionalTraderApproval({
  ctx,
  priceAction,
  pattern,
  tradeDir,
  strategyKey,
  strategyTags = [],
  timeframeSeconds,
  candleSet = null,
  expirationCandles = 1,
}) {
  const setups = priceAction?.setups || {};
  const activeSetups = Object.values(setups).filter((s) => s?.active && s.direction);
  const aligned = activeSetups.filter((s) => s.direction === tradeDir);
  const opposed = activeSetups.filter((s) => s.direction === -tradeDir);

  const lastBody = (priceAction?.lastBodyRatio ?? 0) / 100;
  const tradeWick =
    tradeDir === 1 ? (priceAction?.lastUpper ?? 0) / 100 : (priceAction?.lastLower ?? 0) / 100;
  const rejection =
    tradeDir === 1 ? (priceAction?.lastLower ?? 0) / 100 : (priceAction?.lastUpper ?? 0) / 100;
  const stretch = Math.abs(priceAction?.stretch ?? 0);
  const slope = Math.abs(ctx?.slopeNorm ?? 0);
  const trendAgainst = ctx?.trendDir !== 0 && ctx?.trendDir !== tradeDir;
  const trendStrength = ctx?.trendStrength ?? 0;
  const reversal = strategyKey === 'reversal';
  // O engolfo de perda de força já confirma a reversão; exigir também o pavio
  // seria cobrar duas vezes a mesma confirmação.
  const reversalByEngulf = reversal && strategyTags.includes('engolfo de perda de força');
  const reversalConfirmed =
    reversal && (reversalByEngulf || strategyTags.includes('pavio de rejeição'));

  const checks = [];
  // `record: true` = registro informativo: mostra a leitura no card, mas não
  // bloqueia. Usado nas travas que já são cobradas pelos critérios próprios
  // (qualityOf em strategies.js) ou pelo conjunto de velas — assim o mesmo
  // sinal não é reprovado duas vezes pela mesma condição.
  const addCheck = ({ key, label, severity, relevance = 1, hard = false, record = false }) => {
    const s = clamp(severity, 0, 1);
    const r = clamp(relevance, 0, 1);
    const blocked = !record && s > 0 && (hard || s * r >= BLOCK_LEVEL);
    checks.push({
      key,
      label,
      severity: Math.round(s * 100) / 100,
      relevance: Math.round(r * 100) / 100,
      hard,
      blocked,
    });
  };

  // 1) Leitura complementar. Se a vela já sustenta o viés com força, a
  // ausência de um setup formal não é motivo para bloquear a operação.
  const biasAligned = priceAction?.direction === tradeDir && (priceAction?.strength ?? 0) >= 0.45;
  const setupAlignedSeverity = aligned.length ? 0 : biasAligned ? 0.38 : 0.9;
  addCheck({
    key: 'setupAligned',
    label:
      setupAlignedSeverity === 0
        ? 'leitura complementar alinhada ao sinal'
        : biasAligned
          ? 'sem setup formal, mas o viés da vela sustenta a direção'
          : 'sem leitura complementar alinhada nem viés forte da vela',
    severity: setupAlignedSeverity,
    relevance: reversalConfirmed ? 0.4 : 1,
    record: true,
  });

  // 2) Confirmação exigida pela estratégia vencedora — é a tese da operação.
  // As estratégias objetivas já se validam no fechamento da vela: a própria
  // regra (com as tags objetivas) é a tese, sem exigir segunda confirmação.
  const selfValidated = OBJECTIVE_KEYS.includes(strategyKey) && strategyTags.length > 0;
  const thesis = {
    pullback: setups.pullback?.active && setups.pullback.direction === tradeDir,
    reversal: setups.rejection?.active && setups.rejection.direction === tradeDir,
    flow: setups.continuity?.active && setups.continuity.direction === tradeDir,
    institutional:
      setups.institutional?.active && setups.institutional.direction === tradeDir,
    structural: setups.structural?.active && setups.structural.direction === tradeDir,
    engulf: setups.engulf?.active && setups.engulf.direction === tradeDir,
    ...Object.fromEntries(OBJECTIVE_KEYS.map((key) => [key, selfValidated])),
  };
  const thesisLabel = {
    pullback: 'pullback não confirmado pela leitura vela a vela',
    reversal: 'rejeição na zona não confirmada pela leitura vela a vela',
    flow: 'continuidade limpa não confirmada pela leitura vela a vela',
    institutional: 'zona institucional não confirmada pela leitura vela a vela',
    structural: 'exaustão estrutural não confirmada pela leitura vela a vela',
    engulf: 'engolfo não confirmado pela leitura vela a vela',
    emaPullback: 'pullback na EMA dupla sem confirmação objetiva no fechamento',
    rsiExtreme: 'extremo de RSI sem confirmação objetiva no fechamento',
    bollinger: 'reversão na banda sem confirmação objetiva no fechamento',
    pinbar: 'pin bar sem confirmação objetiva no fechamento',
    impulseEngulf: 'engolfo de impulso sem confirmação objetiva no fechamento',
    microBreak: 'rompimento de micro-estrutura sem confirmação no fechamento',
  };
  if (thesisLabel[strategyKey]) {
    addCheck({
      key: 'strategyConfirmation',
      label: thesis[strategyKey]
        ? 'tese da estratégia confirmada pela leitura vela a vela'
        : `${thesisLabel[strategyKey]} — coberto pelos critérios próprios da estratégia`,
      severity: thesis[strategyKey] ? 0 : 1,
      relevance: reversalByEngulf ? 0.3 : 1,
      // A tese da estratégia vencedora já foi validada pelos critérios
      // próprios dela: aqui a leitura é registro, não segunda trava.
      hard: false,
      record: true,
    });
  }

  // 3) Setup contrário: pesa pela qualidade real e perde relevância na
  // reversão, onde o recuo contra a tendência é o contexto esperado.
  const worstOpposed = opposed.reduce((max, s) => Math.max(max, s.quality ?? 0), 0);
  const opposedSeverity = worstOpposed ? clamp((worstOpposed - 35) / 65, 0, 1) : 0;
  addCheck({
    key: 'opposedSetup',
    label:
      opposedSeverity > 0
        ? 'leitura complementar contrária registrada com relevância reduzida'
        : 'nenhuma leitura complementar contrária',
    severity: opposedSeverity,
    relevance: reversal ? 0.2 : 1,
    record: true,
  });

  // 4) Armadilhas reais, sempre bloqueantes.
  addCheck({
    key: 'dirtyPattern',
    label: 'mercado sujo/lateral',
    severity: pattern?.dirty ? 1 : 0,
    hard: true,
  });
  addCheck({
    key: 'dirtyPriceAction',
    label: 'leitura vela a vela instável',
    severity: priceAction?.dirty ? 1 : 0,
    hard: true,
  });
  addCheck({
    key: 'falseBreakout',
    label: 'rompimento falso',
    severity: priceAction?.falseBreakout ? 1 : 0,
    hard: true,
  });

  // Exaustão só é excessiva quando corpo mínimo E pavio dominante aparecem
  // juntos; uma vela apenas indecisa não invalida a operação.
  const exhaustionInDirection =
    Boolean(priceAction?.exhaustion) && priceAction?.direction === tradeDir;
  const exhaustionSeverity = exhaustionInDirection
    ? clamp((0.38 - lastBody) / 0.28, 0, 1) * 0.6 +
      clamp((tradeWick - 0.42) / 0.3, 0, 1) * 0.4
    : 0;
  addCheck({
    key: 'exhaustion',
    // Corpo/exaustão limítrofe é registro: os critérios próprios da
    // estratégia já cobram a força da vela de gatilho.
    label:
      exhaustionSeverity > 0
        ? 'exaustão leve no sentido da operação — registro'
        : 'sem exaustão no sentido da operação',
    severity: exhaustionSeverity,
    record: true,
  });

  const stretchSeverity = clamp((stretch - 1.7) / 1.1, 0, 1);
  addCheck({
    key: 'stretch',
    label:
      stretchSeverity > 0
        ? `preço ${Math.round(stretch * 100) / 100} ATR da média — acima da faixa ideal, registro`
        : 'preço dentro da distância normal da média',
    severity: stretchSeverity,
    relevance: reversal ? 0.25 : 1,
    record: true,
  });

  // 5) Clareza: bloqueia apenas leitura realmente confusa. Clareza mediana com
  // setup, tendência e simulação alinhados não justifica AGUARDAR.
  const patternClaritySeverity = clamp((40 - (pattern?.clarity ?? 0)) / 25, 0, 1);
  addCheck({
    key: 'patternClarity',
    label:
      patternClaritySeverity > 0
        ? 'clareza do cenário mediana — registro'
        : 'clareza do cenário adequada',
    severity: patternClaritySeverity,
    record: true,
  });
  const priceActionClaritySeverity = clamp((36 - (priceAction?.clarity ?? 0)) / 24, 0, 1);
  addCheck({
    key: 'priceActionClarity',
    label:
      priceActionClaritySeverity > 0
        ? 'leitura vela a vela de clareza mediana — registro'
        : 'leitura vela a vela com clareza',
    severity: priceActionClaritySeverity,
    record: true,
  });
  const compressionSeverity = pattern?.compression ? clamp((0.2 - slope) / 0.1, 0, 1) : 0;
  addCheck({
    key: 'compression',
    label:
      compressionSeverity > 0
        ? 'região travada/suja — registro'
        : 'região com deslocamento normal',
    severity: compressionSeverity,
    record: true,
  });
  const choppySeverity = slope < 0.16 ? clamp(((priceAction?.flips ?? 0) - 2) / 1.8, 0, 1) : 0;
  addCheck({
    key: 'choppy',
    label:
      choppySeverity > 0
        ? 'alternâncias de lateralidade — registro'
        : 'sem alternâncias de lateralidade',
    severity: choppySeverity,
    record: true,
  });

  // 6) Fluxo forte contra a operação só é armadilha sem rejeição nenhuma na
  // zona; a relevância cresce com a força da tendência contrária.
  const counterFlowSeverity = trendAgainst
    ? clamp((trendStrength - 0.4) / 0.5, 0, 1) * clamp(1 - rejection / 0.3, 0, 1)
    : 0;
  addCheck({
    key: 'counterFlow',
    label:
      counterFlowSeverity > 0
        ? 'fluxo contrário presente, sem rejeição clara — registro'
        : 'sem fluxo contrário relevante',
    severity: counterFlowSeverity,
    record: true,
  });

  // 7) Assimetria: entrar muito além da zona inverte o risco/retorno.
  const zoneDist = reversal
    ? tradeDir === 1
      ? (ctx?.distanceToSupport ?? 0)
      : (ctx?.distanceToResistance ?? 0)
    : tradeDir === 1
      ? (ctx?.distanceToResistance ?? 0)
      : (ctx?.distanceToSupport ?? 0);
  const zoneBeyondSeverity = clamp((-1.0 - zoneDist) / 1.0, 0, 1);
  addCheck({
    key: 'zoneBeyond',
    label:
      zoneBeyondSeverity > 0
        ? 'preço além da zona — assimetria registrada'
        : 'preço dentro da zona de assimetria',
    severity: zoneBeyondSeverity,
    record: true,
  });

  // 8) Padrão operacional do app — requisito técnico, não interpretativo.
  addCheck({
    key: 'timeframe',
    label: 'timeframe fora do padrão operacional',
    severity: [1, 5, 10, 15, 30, 60, 300].includes(Number(timeframeSeconds)) ? 0 : 1,
    hard: true,
  });

  // ------------------------------------------------------------------
  // PREMEDITAÇÃO: espaço livre até a barreira à frente do preço e filtro
  // anti-virada no fechamento. Entradas de continuação/impulso precisam de
  // espaço real para sustentar até o fechamento da vela alvo.
  const continuationStrategy = ['pullback', 'emaPullback', 'flow', 'microBreak', 'impulseEngulf'].includes(
    strategyKey,
  );
  const freeSpaceAtr =
    tradeDir === 1 ? (ctx?.distanceToResistance ?? Infinity) : (ctx?.distanceToSupport ?? Infinity);
  const freeSpaceThreshold = continuationStrategy ? 0.18 : 0.08;
  const freeSpaceSeverity =
    !Number.isFinite(freeSpaceAtr) || freeSpaceAtr < 0
      ? 0
      : clamp((freeSpaceThreshold - freeSpaceAtr) / Math.max(freeSpaceThreshold, 1e-9), 0, 1);
  addCheck({
    key: 'freeSpace',
    label:
      freeSpaceSeverity > 0
        ? 'espaço curto até a barreira à frente — já conferido no critério próprio da estratégia'
        : 'espaço livre até a barreira à frente suficiente',
    severity: freeSpaceSeverity,
    relevance: continuationStrategy ? 1 : 0.25,
    hard: false,
    // O espaço até a barreira já é critério próprio (barrierSpace em
    // qualityOf, hard) — aqui só o registro da leitura.
    record: true,
  });

  // TRAVA RÍGIDA DE BARREIRA: com resistência (CALL) ou suporte (PUT) logo à
  // frente, o preço não tem para onde andar. Espaço zerado, negativo ou curto
  // demais para a janela de velas reprova o sinal mesmo quando o conjunto de
  // velas tem score alto. Nível com 2+ toques manda mais que o topo/fundo bruto:
  // rompimento limpo de um nível NÃO validado é continuação, não armadilha.
  const windowCandles = Math.max(1, Math.min(3, Math.round(Number(expirationCandles) || 1)));
  // Folga mínima maior: 0,22 ATR para 1 vela, +0,14 ATR por vela adicional.
  // Entrada apertada perto de zona relevante reprova mesmo com conjunto bonito.
  const requiredSpaceAtr = requiredSpaceForWindow(windowCandles);
  const candleWord = windowCandles === 1 ? 'vela' : 'velas';
  const barrierName = tradeDir === 1 ? 'resistência' : 'suporte';
  const directionLabel = tradeDir === 1 ? 'CALL' : 'PUT';
  const roundAtr = (value) => Math.round(value * 100) / 100;
  const rawSpaceAtr = tradeDir === 1 ? ctx?.distanceToResistance : ctx?.distanceToSupport;
  const lastClose = Number.isFinite(priceAction?.lastClose)
    ? priceAction.lastClose
    : ctx?.last?.c;
  const avgRange = Math.max(ctx?.avgRange ?? 0, 1e-9);
  const memoryLevel = tradeDir === 1 ? candleSet?.memory?.resistance : candleSet?.memory?.support;
  const memoryValidated = Boolean(
    tradeDir === 1 ? candleSet?.memory?.resistanceValidated : candleSet?.memory?.supportValidated,
  );
  // A barreira de memória só conta quando está do lado para onde o sinal vai.
  const validatedAhead =
    memoryValidated &&
    Number.isFinite(memoryLevel) &&
    Number.isFinite(lastClose) &&
    (tradeDir === 1 ? memoryLevel >= lastClose : memoryLevel <= lastClose);
  const validatedSpaceAtr = validatedAhead
    ? (tradeDir === 1 ? memoryLevel - lastClose : lastClose - memoryLevel) / avgRange
    : null;
  const barrierSpaceAtr = Number.isFinite(validatedSpaceAtr) ? validatedSpaceAtr : rawSpaceAtr;
  // Preço apenas encostou/cruzou o nível bruto (<= 0,20 ATR além): sem
  // deslocamento que confirme o rompimento, é armadilha de barreira.
  const gluedToLevel =
    Number.isFinite(rawSpaceAtr) && rawSpaceAtr <= 0 && Math.abs(rawSpaceAtr) <= 0.2;
  const shortForWindow =
    Number.isFinite(barrierSpaceAtr) && barrierSpaceAtr <= requiredSpaceAtr;
  let barrierBlocked = false;
  let barrierReason = '';
  if (validatedAhead && shortForWindow) {
    barrierBlocked = true;
    barrierReason = `${directionLabel} em cima da ${barrierName} validada — ${roundAtr(
      barrierSpaceAtr,
    )} ATR de espaço, mínimo ${requiredSpaceAtr} ATR para ${windowCandles} ${candleWord} até o fechamento`;
  } else if (gluedToLevel) {
    barrierBlocked = true;
    barrierReason = `${directionLabel} colado na ${barrierName} (${roundAtr(
      rawSpaceAtr,
    )} ATR além do nível) — barreira sem rompimento confirmado`;
  } else if (!validatedAhead && barrierSpaceAtr > 0 && shortForWindow) {
    barrierBlocked = true;
    barrierReason = `${directionLabel} com apenas ${roundAtr(
      barrierSpaceAtr,
    )} ATR até a ${barrierName} — curto para ${windowCandles} ${candleWord} (mínimo ${requiredSpaceAtr} ATR)`;
  }
  const breakoutConfirmed =
    Number.isFinite(rawSpaceAtr) && rawSpaceAtr < -0.2 && !validatedAhead && !barrierBlocked;
  addCheck({
    key: 'barrierSpace',
    label: barrierReason
      ? `${barrierReason} — registro: o barrierSpace da estratégia é a trava`
      : 'espaço livre suficiente até a barreira na direção do sinal',
    severity: barrierBlocked ? 1 : 0,
    relevance: 1,
    // Garantia essencial fica com o barrierSpace de qualityOf (1/2/3 velas).
    // Aqui o nível de memória é registro para o card, sem travar de novo.
    hard: false,
    record: true,
  });

  // Filtro anti-virada: coerência entre anatomia, fluxo e direção.
  const lastUpper = (priceAction?.lastUpper ?? 0) / 100;
  const lastLower = (priceAction?.lastLower ?? 0) / 100;
  const lastBodyRatioValue = (priceAction?.lastBodyRatio ?? 0) / 100;
  const emaStretch = Math.abs(priceAction?.stretch ?? 0);
  const weakBodies = lastBodyRatioValue < 0.15;
  const trapReasons = [];
  let antiSeverity = 0;
  if (tradeDir === 1) {
    if (lastUpper >= 0.55) {
      antiSeverity = Math.max(antiSeverity, clamp((lastUpper - 0.5) / 0.25, 0, 1));
      trapReasons.push('pavio superior de rejeição');
    }
    if (weakBodies) {
      antiSeverity = Math.max(antiSeverity, 0.9);
      trapReasons.push('perda de força nos corpos recentes');
    }
    if (emaStretch >= 2.8 && !['pullback', 'emaPullback'].includes(strategyKey)) {
      antiSeverity = Math.max(antiSeverity, clamp((emaStretch - 1.6) / 1.2, 0, 1));
      trapReasons.push('afastamento excessivo acima das EMAs sem pullback');
    }
  } else {
    if (lastLower >= 0.55) {
      antiSeverity = Math.max(antiSeverity, clamp((lastLower - 0.5) / 0.25, 0, 1));
      trapReasons.push('pavio inferior de absorção');
    }
    if (weakBodies) {
      antiSeverity = Math.max(antiSeverity, 0.9);
      trapReasons.push('perda de força vendedora nos corpos recentes');
    }
    if (emaStretch >= 2.8 && !['pullback', 'emaPullback'].includes(strategyKey)) {
      antiSeverity = Math.max(antiSeverity, clamp((emaStretch - 1.6) / 1.2, 0, 1));
      trapReasons.push('afastamento excessivo abaixo das EMAs sem pullback');
    }
  }
  addCheck({
    key: 'antiReversal',
    label: tradeDir === 1 ? 'armadilha de virada de alta no fechamento' : 'armadilha de virada de baixa no fechamento',
    severity: antiSeverity,
    hard: true,
  });

  // Conjunto de velas: bloqueio, zona travada, piso de score de confluência
  // e anatomia do gatilho já são cobrados no próprio candleSet (e no portão
  // do motor). Aqui fica só o registro do diagnóstico — sem reprovar o
  // mesmo sinal quatro vezes pela mesma estrutura.
  if (candleSet) {
    addCheck({
      key: 'candleSetDiagnosis',
      label:
        candleSet.blockReasons?.[0] ||
        `conjunto liberado: score ${candleSet.score ?? 0}/100, ${
          candleSet.diagnosis || 'estrutura ok'
        }${candleSet.proportion?.locked ? ' (zona travada)' : ''}`,
      severity: candleSet.blocked ? 1 : 0,
      relevance: 1,
      record: true,
    });
  }

  // Sustentação até o fechamento: fechamentos anteriores confirmam o movimento.
  const closesConfirm =
    tradeDir === 1
      ? priceAction?.direction === 1 && (priceAction?.strength ?? 0) >= 0.4
      : priceAction?.direction === -1 && (priceAction?.strength ?? 0) >= 0.4;
  addCheck({
    key: 'sustentacaoFechamento',
    label: closesConfirm
      ? 'fechamentos anteriores confirmam sustentação'
      : 'fechamentos anteriores neutros — sustentação cobrada pela simulação do padrão',
    severity: closesConfirm ? 0 : 0.45,
    relevance: 0.7,
    hard: false,
  });

  const blockedChecks = checks.filter((c) => c.blocked);
  return {
    approved: blockedChecks.length === 0,
    reasons: blockedChecks.map((c) => c.label),
    checks,
    blockers: blockedChecks.map((c) => c.key),
    premeditation: {
      discardedTrap:
        [...trapReasons, ...(candleSet?.blockReasons || [])].join(' + ') ||
        'nenhuma armadilha de virada detectada',
      freeSpaceAtr: Math.round(freeSpaceAtr * 100) / 100,
      barrier: barrierName,
      espacoMinimoAtr: requiredSpaceAtr,
      bloqueioBarreira: barrierReason || null,
      rompimentoConfirmado: breakoutConfirmed,
      barreiraValidada: Boolean(validatedAhead),
      sustentation: closesConfirm
        ? 'fechamentos anteriores confirmam sustentação real'
        : 'fechamentos anteriores ainda não confirmam sustentação',
      diagnosticoConjunto: candleSet?.diagnosis || null,
      scoreConfluencia: candleSet?.score ?? null,
      vereditoConjunto: candleSet?.verdict || null,
      expiracaoSugerida: candleSet?.expirationCandles ?? null,
      justificativaConjunto: candleSet?.justification || null,
    },
  };
}
