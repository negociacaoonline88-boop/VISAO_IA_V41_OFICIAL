import {
  analyzeContext,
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
import { bollingerAt, emaPairAt, lastRsi } from './indicators.js';
import { detectRegime } from './regime.js';

// Piso de probabilidade simulada para liberar sinal. Aberto para 68%: a
// leitura estrutural da estratégia vencedora comanda a aprovação, e o gate
// não segura uma entrada que cumpriu todos os critérios próprios.
export const MIN_PROBABILITY = 68;

// Estratégias-base do app. As leituras de alto nível entram na MESMA
// engrenagem: qualificam estrutura, passam pela simulação ancorada no
// timeframe real e pelo mesmo consenso/filtro anti-armadilha.
export const BASE_STRATEGY_KEYS = ['pullback', 'reversal', 'flow'];
export const HIGH_LEVEL_KEYS = ['institutional', 'structural', 'engulf'];
// Estratégias objetivas avaliadas no fechamento da vela. Entram no MESMO
// banco de simulação das iniciais, com os mesmos filtros e o mesmo direito de
// não operar. Quando refinam uma família já existente, somam qualidade à
// validação e à escolha da expiração sem gerar sinal repetido.
export const OBJECTIVE_KEYS = [
  'emaPullback',
  'rsiExtreme',
  'bollinger',
  'pinbar',
  'impulseEngulf',
  'microBreak',
];
export const ALL_STRATEGY_KEYS = [
  'pullback',
  'emaPullback',
  'reversal',
  'rsiExtreme',
  'bollinger',
  'flow',
  'microBreak',
  'institutional',
  'structural',
  'pinbar',
  'engulf',
  'impulseEngulf',
];
// Família conceitual: estratégias da mesma família disputam a mesma tese.
// Só a melhor representante da família entra no consenso (sem duplicidade).
export const STRATEGY_FAMILY = {
  pullback: 'pullback',
  emaPullback: 'pullback',
  reversal: 'reversal',
  rsiExtreme: 'reversal',
  bollinger: 'reversal',
  flow: 'flow',
  microBreak: 'flow',
  institutional: 'institutional',
  structural: 'structural',
  pinbar: 'structural',
  engulf: 'engulf',
  impulseEngulf: 'engulf',
};
export const STRATEGY_LABEL = {
  pullback: 'Pullback e Continuidade',
  emaPullback: 'Pullback com EMA Dupla 9/21',
  reversal: 'Reversão em Zona',
  rsiExtreme: 'RSI(14) Extremo com Contexto',
  bollinger: 'Bandas de Bollinger + RSI',
  flow: 'Fluxo e Pressão de Velas',
  microBreak: 'Rompimento de Micro-Estrutura',
  institutional: 'Zona Institucional e Cerco Curto',
  structural: 'Exaustão Estrutural',
  pinbar: 'Pin Bar em Exaustão',
  engulf: 'Engolfo com Contexto',
  impulseEngulf: 'Engolfo de Impulso',
};
// Janelas simuladas por estratégia (em velas do timeframe real).
export const STRATEGY_EXPIRATIONS = {
  pullback: [1, 2, 3],
  emaPullback: [1, 2, 3],
  reversal: [1, 2, 3],
  rsiExtreme: [1, 2, 3],
  bollinger: [1, 2],
  flow: [1, 2],
  microBreak: [1, 2, 3],
  institutional: [1, 2],
  structural: [1, 2],
  pinbar: [1, 2],
  engulf: [1, 2],
  impulseEngulf: [1, 2],
};
// Regimes em que cada estratégia tem encaixe limpo. Fora deles a leitura é
// rebaixada a observação, mesmo que a regra objetiva tenha fechado.
export const STRATEGY_REGIMES = {
  pullback: ['trend', 'expansion'],
  emaPullback: ['trend'],
  reversal: ['trend', 'range', 'expansion'],
  rsiExtreme: ['range', 'trend'],
  bollinger: ['range', 'trend'],
  flow: ['trend', 'expansion'],
  microBreak: ['trend', 'expansion'],
  institutional: ['trend', 'range', 'expansion'],
  structural: ['trend', 'range', 'expansion'],
  pinbar: ['trend', 'range', 'expansion'],
  engulf: ['trend', 'range', 'expansion'],
  impulseEngulf: ['trend', 'range', 'expansion'],
};

const BASE = (key, label, short) => ({
  key,
  label,
  short,
  direction: null,
  score: 0,
  status: 'invalid',
  reason: '',
  block: null,
  tags: [],
});

export function runStrategies(candles) {
  const ctx = analyzeContext(candles);
  const regime = detectRegime(candles, ctx);
  const results = [
    strategyPullback(candles, ctx),
    strategyEmaPullback(candles, ctx),
    strategyReversal(candles, ctx),
    strategyRsiExtreme(candles, ctx),
    strategyBollinger(candles, ctx),
    strategyFlow(candles, ctx),
    strategyMicroBreak(candles, ctx),
    strategyInstitutional(candles, ctx),
    strategyStructural(candles, ctx),
    strategyPinbar(candles, ctx),
    strategyEngulf(candles, ctx),
    strategyImpulseEngulf(candles, ctx),
  ]
    .map((result) => gateRegime(result, regime))
    .map((result) => applyQuality(result, candles, ctx));
  return { ctx, regime, results };
}

// Regime fora do encaixe da estratégia rebaixa a leitura: a regra objetiva
// fechou, mas o cenário não é o dela. Cenário travado nunca libera sinal.
function gateRegime(result, regime) {
  if (result.status !== 'valid') return result;
  if (!regime.tradeable) {
    return {
      ...result,
      status: 'near',
      score: Math.min(result.score, MIN_PROBABILITY - 6),
      reason: `Cenário ${regime.label} — sinal não liberado neste regime.`,
    };
  }
  const allowed = STRATEGY_REGIMES[result.key] || [];
  if (allowed.length && !allowed.includes(regime.key)) {
    // Regime fora do encaixe é registro informativo: a estratégia já cumpriu
    // os seus próprios critérios (qualityOf) e quem decide é o consenso dos
    // pilares. Não rebaixa a leitura para 'near' por causa do rótulo do regime.
    return {
      ...result,
      regimeFit: {
        ok: false,
        key: regime.key,
        label: regime.label,
        note: `regime ${regime.label} fora do encaixe típico (${allowed.join('/')}) — registro, sem rebaixar a leitura`,
      },
    };
  }
  return {
    ...result,
    regimeFit: { ok: true, key: regime.key, label: regime.label, note: '' },
  };
}

/* ================================================================== *
 * CRITÉRIOS PRÓPRIOS DE QUALIDADE — um conjunto por estratégia
 * Cada uma das 12 estratégias tem os SEUS critérios: não existe filtro
 * único genérico. A regra objetiva pode ter fechado, mas se a estrutura
 * própria daquela estratégia não se sustenta — ou se não houver espaço
 * livre até a barreira (barrierSpace) para a janela de velas dela — a
 * leitura fica em espera/observação e não entra no consenso.
 * ================================================================== */

const roundAtr = (value) => Math.round((Number(value) || 0) * 100) / 100;
const pctText = (value) => `${Math.round(clamp(value, 0, 1) * 100)}%`;

// Folga mínima até a barreira (em ATR) para a janela de 1–3 velas. Fonte
// única da conta: o filtro profissional (barrierSpace) usa exatamente esta
// função, então critério da estratégia e trava final nunca divergem.
export function requiredSpaceForWindow(candles) {
  const windowCandles = clamp(Math.round(Number(candles) || 1), 1, 3);
  return roundAtr(0.14 + 0.1 * (windowCandles - 1));
}

function overlapsOf(list) {
  const overlaps = [];
  for (let i = 1; i < list.length; i += 1) {
    const prev = list[i - 1];
    const current = list[i];
    const overlap = Math.max(0, Math.min(prev.h, current.h) - Math.max(prev.l, current.l));
    overlaps.push(overlap / Math.max(Math.min(range(prev), range(current)), 1e-9));
  }
  return overlaps;
}

/**
 * Lê os critérios próprios da estratégia. Cada chave tem o seu conjunto,
 * com o seu peso e as suas travas duras — nada de régua genérica.
 */
function qualityOf(result, candles, ctx) {
  const checks = [];
  const add = (key, label, ok, { weight = 1, hard = false } = {}) => {
    checks.push({ key, label, ok: Boolean(ok), weight, hard });
  };
  const key = result.key;
  const dir = result.direction === 1 || result.direction === -1 ? result.direction : 0;
  const n = candles.length;
  const last = candles[n - 1];
  if (!last) {
    return {
      key,
      score: 0,
      passed: 0,
      total: 0,
      ok: false,
      blocked: false,
      checks: [],
      failed: ['velas insuficientes para os critérios próprios'],
      hardFailed: [],
      label: '0/0 critérios próprios cumpridos',
    };
  }
  const prev = candles[n - 2] || last;
  const avg = Math.max(ctx?.avgRange ?? range(last), 1e-9);
  const emaNow = Number.isFinite(ctx?.emaNow) ? ctx.emaNow : last.c;
  const slope = Number(ctx?.slopeNorm ?? 0);
  const trendStrength = Number(ctx?.trendStrength ?? 0);
  const trendDir = ctx?.trendDir ?? 0;
  const lastDir = direction(last);
  const lastBody = bodyRatio(last);
  const lastRange = Math.max(range(last), 1e-9);
  const longSide = dir === 1;
  const stretch = Math.abs(last.c - emaNow) / avg;
  const rejectionWick =
    dir === 1 ? wickRatio(last, 'down') : dir === -1 ? wickRatio(last, 'up') : 0;
  const windowCandles = Math.max(1, Math.min(3, (STRATEGY_EXPIRATIONS[key] || [1])[0]));
  const requiredSpace = requiredSpaceForWindow(windowCandles);
  const rawSpace =
    dir === 1 ? ctx?.distanceToResistance : dir === -1 ? ctx?.distanceToSupport : null;
  const spaceKnown = Number.isFinite(rawSpace) && dir !== 0;
  // Barreira colada (encostou/cruzou o nível sem deslocamento) ou curta para
  // a janela mínima → sem espaço livre: a leitura não é liberada.
  const glued = spaceKnown && rawSpace <= 0 && Math.abs(rawSpace) <= 0.2;
  const shortSpace = spaceKnown && rawSpace >= 0 && rawSpace < requiredSpace;
  const barrierName = longSide ? 'resistência' : 'suporte';
  const barrierOk = !spaceKnown || (!glued && !shortSpace);
  const barrierLabel = spaceKnown
    ? `${barrierName} a ${roundAtr(rawSpace)} ATR — mínimo ${requiredSpace} ATR para ${windowCandles} ${
        windowCandles === 1 ? 'vela' : 'velas'
      }`
    : `${barrierName} sem nível mapeado — espaço não limita a operação`;

  switch (key) {
    /* Fluxo e Pressão de Velas: fluxo coerente, corpos dominantes, pavio
     * contrário contido, sobreposição controlada e espaço até a barreira. */
    case 'flow': {
      const window = candles.slice(-4);
      const aligned = window.filter((candle) => direction(candle) === dir).length;
      const bodyAvg = mean(window.map(bodyRatio));
      const counterWick = mean(
        window.map((candle) =>
          longSide ? wickRatio(candle, 'up') : wickRatio(candle, 'down'),
        ),
      );
      const overlapAvg = mean(overlapsOf(candles.slice(-5)));
      const slopeOk = longSide ? slope >= 0.16 : slope <= -0.16;
      add('fluxo', `${aligned}/4 velas no sentido do fluxo`, aligned >= 3);
      add('corpoDominante', `corpo médio ${pctText(bodyAvg)} (mínimo 60%)`, bodyAvg >= 0.6);
      add(
        'pavioContrario',
        `pavio contrário ${pctText(counterWick)} (máximo 30%)`,
        counterWick <= 0.3,
      );
      add(
        'sobreposicao',
        `sobreposição ${pctText(overlapAvg)} (máximo 55%)`,
        overlapAvg <= 0.55,
        { weight: 0.8 },
      );
      add('inclinacao', `inclinação ${roundAtr(slope)} a favor do fluxo`, slopeOk, {
        weight: 0.8,
      });
      add(
        'esticamento',
        `esticamento ${roundAtr(stretch)} ATR (máximo 2,4)`,
        stretch <= 2.4,
        { weight: 0.8 },
      );
      break;
    }
    /* Rompimento de Micro-Estrutura: rompimento limpo das 10 velas
     * anteriores com buffer real, corpo consistente e espaço compatível. */
    case 'microBreak': {
      const prior = candles.slice(-11, -1);
      const priorHigh = Math.max(...prior.map((candle) => candle.h));
      const priorLow = Math.min(...prior.map((candle) => candle.l));
      const buffer = longSide ? (last.c - priorHigh) / avg : (priorLow - last.c) / avg;
      const blockingWick = longSide
        ? upperWick(last) / lastRange
        : lowerWick(last) / lastRange;
      const structureWidth = (priorHigh - priorLow) / avg;
      add(
        'bufferRompimento',
        `folga do rompimento ${roundAtr(buffer)} ATR (mínimo 0,08)`,
        buffer >= 0.08,
      );
      add(
        'corpoConsistente',
        `corpo ${pctText(lastBody)} (mínimo 55%)`,
        lastBody >= 0.55 && body(last) >= avg * 0.5,
      );
      add(
        'pavioBloqueio',
        `pavio bloqueando a continuação ${pctText(blockingWick)} (máximo 35%)`,
        blockingWick <= 0.35,
      );
      add('liquidez', `range ${roundAtr(lastRange / avg)} ATR (mínimo 0,7)`, lastRange >= avg * 0.7, {
        weight: 0.9,
      });
      add(
        'microEstrutura',
        `largura da micro-estrutura ${roundAtr(structureWidth)} ATR (mínimo 1,2)`,
        structureWidth >= 1.2,
        { weight: 0.9 },
      );
      break;
    }
    /* Pullback e Continuidade: tendência clara, recuo contido e retomada
     * limpa a favor da tendência. */
    case 'pullback': {
      const collections = [];
      for (let i = n - 2; i >= Math.max(0, n - 4); i -= 1) {
        if (direction(candles[i]) === -trendDir) collections.unshift(candles[i]);
        else break;
      }
      const correctionBody = collections.length ? mean(collections.map(body)) : 0;
      const impulseEnd = n - 1 - collections.length;
      const impulses = candles
        .slice(Math.max(0, impulseEnd - 7), impulseEnd)
        .filter((candle) => direction(candle) === trendDir);
      const impulseBody = Math.max(mean(impulses.map(body)), avg * 0.25);
      const confirmLevel = collections.length
        ? trendDir === 1
          ? Math.max(...collections.map((candle) => candle.h))
          : Math.min(...collections.map((candle) => candle.l))
        : last.c;
      const resumed =
        trendDir === 1 ? lastDir === 1 && last.c > confirmLevel : lastDir === -1 && last.c < confirmLevel;
      add(
        'tendenciaClara',
        `tendência ${trendDir === 1 ? 'de alta' : 'de baixa'} com força ${pctText(trendStrength)} (mínimo 25%)`,
        trendDir !== 0 && trendDir === dir && trendStrength >= 0.25,
      );
      add(
        'recuoContido',
        `recuo ${pctText(correctionBody / Math.max(impulseBody, 1e-9))} do impulso (máximo 80%)`,
        collections.length > 0 && correctionBody <= impulseBody * 0.95,
      );
      add('retomadaLimpa', 'fechamento de retomada além do recuo', resumed);
      break;
    }
    /* Pullback com EMA Dupla 9/21: EMAs alinhadas e inclinadas, respiro na
     * EMA 9 sem esticamento excessivo da EMA 21 e confirmação direcional. */
    case 'emaPullback': {
      const closes = candles.map((candle) => candle.c);
      const pair = emaPairAt(closes, avg, 9, 21);
      const fast = pair?.fast ?? emaNow;
      const slow = pair?.slow ?? emaNow;
      const aligned = pair
        ? (fast > slow && pair.fastSlope > 0.02 && pair.slowSlope > 0.01) ||
          (fast < slow && pair.fastSlope < -0.02 && pair.slowSlope < -0.01)
        : false;
      const toSlow = Math.abs(last.c - slow) / avg;
      const touched = longSide
        ? last.l <= fast + avg * 0.2 && last.h >= Math.min(fast, slow) - avg * 0.35
        : last.h >= fast - avg * 0.2 && last.l <= Math.max(fast, slow) + avg * 0.35;
      const coherent = lastDir === dir || rejectionWick >= 0.3;
      add('emasAlinhadas', 'EMAs 9/21 alinhadas e inclinadas na mesma direção', aligned);
      add('respiroMedia', 'toque/respiro na EMA 9 ou entre as EMAs', touched);
      add(
        'esticamentoEma21',
        `esticamento da EMA 21 ${roundAtr(toSlow)} ATR (máximo 2,4)`,
        toSlow <= 2.4,
        { weight: 0.9 },
      );
      add('coerenciaVela', 'vela coerente ou com rejeição na média', coherent);
      break;
    }
    /* Reversão em Zona: zona relevante, rejeição/perda de força clara e
     * bloqueio quando houver fluxo forte/íngreme sem rejeição. */
    case 'reversal': {
      const upZone =
        (ctx?.distanceToResistance ?? 9) <= (ctx?.distanceToSupport ?? 9);
      const zoneDistance = Math.min(
        ctx?.distanceToSupport ?? 9,
        ctx?.distanceToResistance ?? 9,
      );
      const moveDir = upZone ? 1 : -1;
      const rejection = moveDir === 1 ? wickRatio(last, 'up') : wickRatio(last, 'down');
      const engulfLoss =
        moveDir === 1
          ? lastDir === -1 && last.c < Math.min(prev.o, prev.c) && body(last) > body(prev) * 0.9
          : lastDir === 1 && last.c > Math.max(prev.o, prev.c) && body(last) > body(prev) * 0.9;
      const steep = Math.abs(slope) >= 0.55;
      add(
        'zonaRelevante',
        `topo/fundo relevante a ${roundAtr(zoneDistance)} ATR do preço`,
        zoneDistance <= 0.85,
      );
      add(
        'perdaDeForca',
        `rejeição ${pctText(rejection)} ou engolfo de perda de força`,
        rejection >= 0.35 || engulfLoss,
      );
      add(
        'semViradaForcada',
        'fluxo íngreme sem rejeição na zona',
        !(steep && rejection < 0.24 && !engulfLoss),
        { hard: true },
      );
      break;
    }
    /* RSI(14) Extremo com Contexto: extremo real com recuperação na vela e
     * contexto coerente (sem forçar contra tendência forte). */
    case 'rsiExtreme': {
      const rsi = Number(lastRsi(candles.map((candle) => candle.c), 14));
      const rsiOk = Number.isFinite(rsi) && (dir === 1 ? rsi <= 30 : rsi >= 70);
      const recovered = lastDir === dir || rejectionWick >= 0.3;
      const againstTrend = trendStrength >= 0.4 && trendDir === -dir;
      add(
        'rsiExtremo',
        `RSI(14) ${Number.isFinite(rsi) ? roundAtr(rsi) : '—'} no extremo exigido (30/70)`,
        rsiOk,
      );
      add('recuperacaoVela', 'vela de recuperação no fechamento', recovered);
      add(
        'contexto',
        'extremo contra tendência forte — correção não é reversão',
        !againstTrend,
        { hard: true },
      );
      break;
    }
    /* Bandas de Bollinger + RSI: contexto de banda/RSI coerente, bloqueando
     * rompimentos fortes com corpo dominante disfarçados de reversão. */
    case 'bollinger': {
      const closes = candles.map((candle) => candle.c);
      const band = bollingerAt(closes, 20, 2);
      const rsi = Number(lastRsi(closes, 14));
      const touchedBand = band
        ? dir === 1
          ? last.c <= band.lower
          : last.c >= band.upper
        : false;
      const recovered =
        dir === 1
          ? last.c >= (band?.lower ?? last.c) || rejectionWick >= 0.35
          : last.c <= (band?.upper ?? last.c) || rejectionWick >= 0.35;
      const oscillator = dir === 1 ? rsi <= 42 : rsi >= 58;
      const impulseBreak =
        Boolean(band?.expanding) && lastBody >= 0.6 && lastDir === dir;
      add('toqueBanda', 'fechamento no toque/extrapolação da banda', touchedBand);
      add('recuperacaoVela', 'recuperação na vela do toque', recovered);
      add(
        'oscilador',
        `RSI(14) ${Number.isFinite(rsi) ? roundAtr(rsi) : '—'} confirmando a reversão`,
        oscillator,
      );
      add(
        'semRompimento',
        'bandas abrindo com corpo dominante (rompimento disfarçado)',
        !impulseBreak,
        { hard: true },
      );
      break;
    }
    /* Zona Institucional e Cerco Curto: defesa real da zona/muralha com
     * rejeição ou fechamento de volta para dentro. */
    case 'institutional': {
      const local = candles.slice(-11, -1);
      const localHigh = Math.max(...local.map((candle) => candle.h));
      const localLow = Math.min(...local.map((candle) => candle.l));
      const nearestTo = (levels) =>
        levels.length
          ? levels.reduce(
              (best, price) =>
                Math.abs(last.c - price) < Math.abs(last.c - best) ? price : best,
              levels[0],
            )
          : null;
      const upZone = nearestTo([localHigh, ctx?.resistance].filter(Number.isFinite));
      const downZone = nearestTo([localLow, ctx?.support].filter(Number.isFinite));
      const zone = longSide ? downZone : upZone;
      const tradeWick = longSide
        ? wickRatio(last, 'down')
        : wickRatio(last, 'up');
      const touched = Number.isFinite(zone)
        ? longSide
          ? last.l <= zone + avg * 0.05 && last.c >= zone - avg * 0.1
          : last.h >= zone - avg * 0.05 && last.c <= zone + avg * 0.1
        : false;
      const brokeFranco = Number.isFinite(zone)
        ? longSide
          ? lastDir === -1 && last.c < zone - avg * 0.1 && lastBody >= 0.6
          : lastDir === 1 && last.c > zone + avg * 0.1 && lastBody >= 0.6
        : false;
      add(
        'zonaMapeada',
        'zona de curto prazo ou muralha mapeada',
        Number.isFinite(zone),
      );
      // A defesa da zona é a MESMA da regra: rejeição por pavio OU
      // fechamento de volta para dentro — não cobrar uma sem a outra.
      const closedBack = Number.isFinite(zone)
        ? longSide
          ? last.c >= zone + avg * 0.05
          : last.c <= zone - avg * 0.05
        : false;
      add(
        'defesaNaZona',
        `defesa na zona com rejeição ${pctText(tradeWick)} ou fechamento de volta`,
        touched && (tradeWick >= 0.35 || closedBack),
      );
      add(
        'semRompimentoFranco',
        'rompimento franco da zona com corpo cheio',
        !brokeFranco,
        { hard: true },
      );
      break;
    }
    /* Exaustão Estrutural: esticamento real com pavio contrário dominante,
     * fechamento contra e amplitude acima da média anterior. */
    case 'structural': {
      const stretchSigned = (last.c - emaNow) / avg;
      const moveDir =
        (ctx?.runUp ?? 0) >= 3
          ? 1
          : (ctx?.runDown ?? 0) >= 3
            ? -1
            : stretchSigned >= 1.35
              ? 1
              : stretchSigned <= -1.35
                ? -1
                : 0;
      const avgPrevRange = mean(candles.slice(-11, -1).map(range));
      const oppWick =
        moveDir === 1 ? upperWick(last) : moveDir === -1 ? lowerWick(last) : 0;
      const bodySize = body(last);
      add(
        'esticamentoReal',
        `movimento esticado ${roundAtr(stretchSigned)} ATR / corrida de ${Math.max(
          ctx?.runUp ?? 0,
          ctx?.runDown ?? 0,
        )} velas`,
        moveDir !== 0,
      );
      add(
        'pavioContrario',
        `pavio contrário ${
          bodySize > 1e-9 ? `${roundAtr(oppWick / bodySize)}x` : '—'
        } o corpo (mínimo 1,25x)`,
        oppWick > 0 && oppWick >= bodySize * 1.25,
      );
      add(
        'fechamentoContra',
        'fechamento contra o esticamento',
        moveDir !== 0 && lastDir === -moveDir,
      );
      add(
        'amplitudeConsistente',
        `amplitude ${roundAtr(lastRange / Math.max(avgPrevRange, 1e-9))}x a média anterior`,
        lastRange > avgPrevRange,
      );
      break;
    }
    /* Pin Bar em Exaustão: pavio de rejeição dominante, corpo contido,
     * fechamento favorável e contexto de topo/fundo/zona. */
    case 'pinbar': {
      const size = lastRange;
      const wickFrac = longSide ? lowerWick(last) / size : upperWick(last) / size;
      const bodyFrac = body(last) / size;
      const local = candles.slice(-11, -1);
      const localLow = Math.min(...local.map((candle) => candle.l));
      const localHigh = Math.max(...local.map((candle) => candle.h));
      const atBottom =
        last.l <= localLow + avg * 0.35 || (ctx?.distanceToSupport ?? 9) <= 1;
      const atTop =
        last.h >= localHigh - avg * 0.35 || (ctx?.distanceToResistance ?? 9) <= 1;
      const favorableClose = longSide
        ? last.c >= last.l + size * 0.5
        : last.c <= last.l + size * 0.5;
      add(
        'pavioDominante',
        `pavio de rejeição ${pctText(wickFrac)} do range (mínimo 55%)`,
        wickFrac >= 0.55,
      );
      add('corpoContido', `corpo ${pctText(bodyFrac)} do range (máximo 35%)`, bodyFrac <= 0.35);
      add('fechamentoFavoravel', 'fechamento na metade favorável da vela', favorableClose);
      add(
        'contextoTopoFundo',
        'topo/fundo local ou zona relevante para a exaustão',
        longSide ? atBottom : atTop,
      );
      break;
    }
    /* Engolfo com Contexto: engolfo real do corpo anterior, contexto limpo
     * e espaço até a barreira. */
    case 'engulf': {
      const prevOpposite = direction(prev) === -dir;
      const prevHigh = Math.max(prev.o, prev.c);
      const prevLow = Math.min(prev.o, prev.c);
      const engulfs = longSide
        ? last.o <= prevLow && last.c > prevHigh
        : last.o >= prevHigh && last.c < prevLow;
      const upperBand = emaNow + avg * 2.2;
      const lowerBand = emaNow - avg * 2.2;
      const outsideBand = last.c > upperBand || last.c < lowerBand;
      const dirty = lastBody < 0.5 || lastRange < avg * 0.8;
      const nearZone = longSide
        ? (ctx?.distanceToSupport ?? 9) <= 0.9
        : (ctx?.distanceToResistance ?? 9) <= 0.9;
      const context = nearZone || trendDir === dir;
      add('engolfoReal', 'engolfo do corpo da vela anterior contrária', prevOpposite && engulfs);
      add('corpoMaior', 'corpo do engolfo maior que o da anterior', body(last) > body(prev));
      add('contextoLimpo', 'contexto de estrutura/tendência limpo', context && !dirty);
      add('dentroDasBandas', 'fechamento dentro das bandas de volatilidade', !outsideBand);
      break;
    }
    /* Engolfo de Impulso: engolfo com impulso real e sem trava imediata
     * na barreira para a janela. */
    case 'impulseEngulf': {
      const prevOpposite = direction(prev) === -dir;
      const prevHigh = Math.max(prev.o, prev.c);
      const prevLow = Math.min(prev.o, prev.c);
      const engulfs = longSide
        ? last.o <= prevLow && last.c > prevHigh
        : last.o >= prevHigh && last.c < prevLow;
      const impulse = body(last) >= body(prev) * 1.1 && lastBody >= 0.55;
      const nearZone = longSide
        ? (ctx?.distanceToSupport ?? 9) <= 1
        : (ctx?.distanceToResistance ?? 9) <= 1;
      add('engolfoReal', 'engolfo do corpo da vela anterior contrária', prevOpposite && engulfs);
      add('impulsoReal', 'corpo do engolfo com impulso (1,1x e 55% do range)', impulse);
      add(
        'contextoTendenciaZona',
        'tendência ou zona coerente com o impulso',
        trendDir === dir || nearZone,
      );
      break;
    }
    default:
      add('criterioProprio', `estratégia sem conjunto próprio (${key})`, false);
      break;
  }

  add('barrierSpace', barrierLabel, barrierOk, { hard: true });

  const failed = checks.filter((check) => !check.ok);
  const hardFailed = failed.filter((check) => check.hard);
  const totalWeight = checks.reduce((sum, check) => sum + check.weight, 0);
  const passedWeight = checks.reduce(
    (sum, check) => sum + (check.ok ? check.weight : 0),
    0,
  );
  const score = totalWeight ? Math.round((passedWeight / totalWeight) * 100) : 0;
  const passed = checks.length - failed.length;
  return {
    key,
    score,
    passed,
    total: checks.length,
    ok: failed.length === 0,
    blocked: hardFailed.length > 0,
    checks,
    failed: failed.map((check) => check.label),
    hardFailed: hardFailed.map((check) => check.label),
    label: `${passed}/${checks.length} critérios próprios cumpridos`,
  };
}

// Estratégia só vira sinal quando cumpre os SEUS critérios. Sem espaço até
// a barreira para a janela dela, em espera/bloqueado — nunca aprovação forçada.
function applyQuality(result, candles, ctx) {
  const quality = qualityOf(result, candles, ctx);
  if (result.status !== 'valid') return { ...result, quality };
  if (quality.ok) return { ...result, quality };
  return {
    ...result,
    status: quality.blocked ? 'blocked' : 'near',
    score: Math.min(result.score, quality.blocked ? 40 : MIN_PROBABILITY - 6),
    quality,
    reason: quality.blocked
      ? `Critério próprio bloqueante não cumprido: ${quality.hardFailed[0]}.`
      : `Critérios próprios da estratégia não cumpridos: ${quality.failed[0]}.`,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 1 — Pullback e Continuidade de Tendência
 * ------------------------------------------------------------------ */
function strategyPullback(candles, ctx) {
  const meta = BASE('pullback', 'Pullback e Continuidade', 'Pullback');
  const n = candles.length;
  if (n < 12) return { ...meta, reason: 'Aguardando velas suficientes para ler a tendência.' };
  if (!ctx.trendDir) {
    return { ...meta, reason: 'Tendência dominante não identificada — inclinação neutra.' };
  }
  if (ctx.trendStrength < 0.25) {
    return { ...meta, reason: 'Inclinação fraca; pullback sem qualidade para operar.' };
  }

  const trend = ctx.trendDir;
  const corrections = [];
  for (let i = n - 2; i >= Math.max(0, n - 3); i -= 1) {
    if (direction(candles[i]) === -trend) corrections.push(candles[i]);
    else break;
  }
  if (!corrections.length) {
    return { ...meta, reason: 'Sem recuo contra a tendência nas últimas velas.' };
  }

  const correction = corrections[0];
  const correctionStart = n - 1 - corrections.length;
  const impulses = candles
    .slice(Math.max(0, correctionStart - 7), correctionStart)
    .filter((c) => direction(c) === trend);
  const avgImpulseBody = Math.max(mean(impulses.map(body)), ctx.avgRange * 0.25);
  const maxCorrectionBody = Math.max(...corrections.map(body));

  // Regra explícita do briefing: correção explosiva contra a tendência descarta o pullback.
  if (maxCorrectionBody > avgImpulseBody * 0.95) {
    return {
      ...meta,
      direction: trend,
      status: 'invalid',
      score: 20,
      reason: 'Correção com corpo explosivo contra a tendência — pullback descartado.',
    };
  }

  const bodyOk = maxCorrectionBody < avgImpulseBody * 0.8;
  const rejectionRatio = trend === 1 ? wickRatio(correction, 'down') : wickRatio(correction, 'up');
  const rejection = rejectionRatio >= 0.26;

  // Zona intermediária: recuo de 18% a 70% do trecho de impulso anterior.
  const impulseEdge = trend === 1
    ? Math.max(...candles.slice(Math.max(0, correctionStart - 7), correctionStart).map((c) => c.h))
    : Math.min(...candles.slice(Math.max(0, correctionStart - 7), correctionStart).map((c) => c.l));
  const retrace = trend === 1
    ? (impulseEdge - correction.l) / Math.max(ctx.avgRange, 1e-9)
    : (correction.h - impulseEdge) / Math.max(ctx.avgRange, 1e-9);
  const inMidZone = retrace >= 0.18 && retrace <= 3.2;
  const nearEma =
    Math.abs(correction.c - ctx.emaNow) <= ctx.avgRange * 0.9 ||
    (trend === 1 ? correction.l <= ctx.emaNow : correction.h >= ctx.emaNow);

  const last = candles[n - 1];
  const confirmLevel =
    trend === 1
      ? Math.max(...corrections.map((c) => c.h))
      : Math.min(...corrections.map((c) => c.l));
  const confirmed =
    trend === 1
      ? direction(last) === 1 && last.c > confirmLevel
      : direction(last) === -1 && last.c < confirmLevel;

  const tags = [];
  let score = 40 + ctx.trendStrength * 12;
  if (bodyOk) {
    score += 8;
    tags.push('corpo de correção curto');
  }
  if (maxCorrectionBody <= avgImpulseBody * 0.5) {
    score += 4;
    tags.push('correção bem contida');
  }
  if (inMidZone) {
    score += 7;
    tags.push('recuo na zona intermediária');
  }
  if (nearEma) {
    score += 4;
    tags.push('próximo da média visual');
  }
  if (rejection) {
    score += 8 + Math.min(6, (rejectionRatio - 0.26) * 25);
    tags.push('pavio de rejeição');
  }
  if (confirmed) {
    score += 11;
    tags.push('confirmação de retomada');
  }
  score = clamp(Math.round(score), 0, 97);

  if (confirmed && rejection && bodyOk && score >= 80) {
    return {
      ...meta,
      direction: trend,
      status: 'valid',
      score,
      tags,
      reason: `Pullback com rejeição na tendência de ${trend === 1 ? 'alta' : 'baixa'} + confirmação.`,
    };
  }

  let reason = 'Correção sem rejeição clara na ponta do recuo.';
  if (!confirmed && rejection && bodyOk) {
    reason = 'Correção sadia; aguardando vela de confirmação a favor da tendência.';
  } else if (!bodyOk) {
    reason = 'Corpo da correção ainda grande para um pullback confiável.';
  } else if (!rejection) {
    reason = 'Sem pavio de rejeição na ponta do recuo.';
  }
  return {
    ...meta,
    direction: trend,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 2 — Reversão / Anti-Virada em Zona
 * ------------------------------------------------------------------ */
function strategyReversal(candles, ctx) {
  const meta = BASE('reversal', 'Reversão em Zona', 'Reversão');
  const n = candles.length;
  if (n < 14) return { ...meta, reason: 'Aguardando velas para mapear topo e fundo relevantes.' };

  const last = candles[n - 1];
  const prev = candles[n - 2];
  const zoneUp = ctx.distanceToResistance <= ctx.distanceToSupport;
  const zoneDistance = zoneUp ? ctx.distanceToResistance : ctx.distanceToSupport;
  if (zoneDistance > 0.85) {
    return { ...meta, reason: 'Preço longe de topo/fundo relevante — sem zona para reversão.' };
  }

  const moveDir = zoneUp ? 1 : -1;
  const rejection = moveDir === 1 ? wickRatio(last, 'up') : wickRatio(last, 'down');
  const engulf = moveDir === 1
    ? direction(last) === -1 && last.c < Math.min(prev.o, prev.c) && body(last) > body(prev) * 0.9
    : direction(last) === 1 && last.c > Math.max(prev.o, prev.c) && body(last) > body(prev) * 0.9;

  const bodies = candles.slice(-4).map(body);
  const contraction = body(last) < mean(bodies.slice(0, 3)) * 0.78;
  const stretch =
    Math.max(...candles.slice(-8).map((c) => c.h)) -
      Math.min(...candles.slice(-8).map((c) => c.l)) >=
    ctx.avgRange * 2.6;
  const run = moveDir === 1 ? ctx.runUp : ctx.runDown;
  const exhaustion = contraction || run >= 3 || stretch;
  const zoneTouch = zoneDistance <= 0.35;
  const steep = Math.abs(ctx.slopeNorm) >= 0.55;
  const weakRejection = rejection < 0.24 && !engulf;

  // BLOQUEIO ANTI-VIRADA: fluxo íngreme e sem rejeição na zona.
  if (steep && weakRejection) {
    return {
      ...meta,
      status: 'blocked',
      score: 34,
      block: {
        direction: moveDir === 1 ? -1 : 1,
        text:
          moveDir === 1
            ? 'NÃO VENDER — alta íngreme sem rejeição na zona'
            : 'NÃO COMPRAR — baixa íngreme sem rejeição na zona',
      },
      reason: `Bloqueio anti-virada: ${moveDir === 1 ? 'alta' : 'baixa'} forte sem perda de força na zona.`,
    };
  }

  let score = 45 + (zoneTouch ? 10 : 4) + rejection * 30;
  if (engulf) score += 8;
  if (contraction) score += 8;
  if (stretch) score += 6;
  if (run >= 3) score += 5;
  score = clamp(Math.round(score), 0, 97);

  const tags = [];
  if (zoneTouch) tags.push('toque na zona extrema');
  if (rejection >= 0.32) tags.push('pavio de rejeição');
  if (engulf) tags.push('engolfo de perda de força');
  if (contraction) tags.push('corpos em exaustão');
  if (stretch) tags.push('movimento esticado');

  const valid = zoneTouch && (rejection >= 0.35 || engulf) && score >= 80;
  if (valid) {
    return {
      ...meta,
      direction: -moveDir,
      status: 'valid',
      score,
      tags,
      reason: zoneUp
        ? 'Exaustão em resistência com rejeição/engolfo.'
        : 'Exaustão em suporte com rejeição/engolfo.',
    };
  }

  let reason = 'Aproximação da zona sem toque efetivo — aguardando.';
  if (zoneTouch && !exhaustion) reason = 'Toque na zona sem sinal de exaustão do movimento.';
  else if (zoneTouch) reason = 'Zona tocada; falta pavio claro de rejeição ou engolfo.';
  return {
    ...meta,
    direction: -moveDir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 3 — Fluxo, Momentum e Pressão de Velas
 * ------------------------------------------------------------------ */
function strategyFlow(candles, ctx) {
  const meta = BASE('flow', 'Fluxo e Pressão de Velas', 'Fluxo');
  const n = candles.length;
  if (n < 12) return { ...meta, reason: 'Aguardando velas para medir pressão de corpo.' };

  const windowCandles = candles.slice(-4);
  const dirs = windowCandles.map(direction);
  const bullish = dirs.filter((d) => d === 1).length;
  const bearish = dirs.filter((d) => d === -1).length;
  const sign = bullish >= 3 && bullish > bearish ? 1 : bearish >= 3 && bearish > bullish ? -1 : 0;
  if (!sign) {
    return { ...meta, reason: 'Sem sequência limpa de velas de força nas últimas 3–4 velas.' };
  }

  const clean = dirs.filter((d) => d === sign).length >= 3;
  const avgBody = mean(windowCandles.map(bodyRatio));
  const counterWick = mean(
    windowCandles.map((c) => (sign === 1 ? wickRatio(c, 'up') : wickRatio(c, 'down'))),
  );
  const slopeOk = sign === 1 ? ctx.slopeNorm >= 0.16 : ctx.slopeNorm <= -0.16;
  const priorHigh = Math.max(...candles.slice(-9, -1).map((c) => c.h));
  const priorLow = Math.min(...candles.slice(-9, -1).map((c) => c.l));
  const last = candles[n - 1];
  const breakout = sign === 1 ? last.c > priorHigh : last.c < priorLow;
  const extended = sign === 1
    ? ctx.distanceToResistance >= -0.08 && ctx.distanceToResistance <= 0.32
    : ctx.distanceToSupport >= -0.08 && ctx.distanceToSupport <= 0.32;

  const tags = [];
  if (avgBody >= 0.62) tags.push('corpo dominante');
  if (breakout) tags.push('rompimento de consolidação');
  if (counterWick <= 0.28) tags.push('pouco pavio contrário');

  let score = 52 + avgBody * 20 + Math.min(Math.abs(ctx.slopeNorm), 0.7) * 14;
  if (breakout) score += 8;
  if (clean) score += 4;
  score += counterWick <= 0.2 ? 4 : counterWick <= 0.28 ? 2 : 0;
  score -= Math.max(0, counterWick - 0.2) * 20;
  score = clamp(Math.round(score), 0, 97);

  const stretchedRun = sign === 1 ? (ctx.runUp ?? 0) >= 4 : (ctx.runDown ?? 0) >= 4;
  if (stretchedRun && !breakout) {
    return {
      ...meta,
      direction: sign,
      status: 'near',
      score: Math.min(score, MIN_PROBABILITY - 8),
      tags,
      reason: 'Sequência esticada sem respiro — risco alto de exaustão e devolução no fechamento.',
    };
  }

  if (extended && !breakout) {
    return {
      ...meta,
      direction: sign,
      status: 'near',
      score: Math.min(score, MIN_PROBABILITY - 8),
      tags,
      reason: 'Fluxo colado em zona extrema — sem espaço para a próxima vela.',
    };
  }

  const bodyOk = avgBody >= 0.62;
  const wickOk = counterWick <= 0.3;
  const valid =
    clean &&
    bodyOk &&
    slopeOk &&
    !extended &&
    (breakout || (avgBody >= 0.7 && wickOk)) &&
    score >= 80;

  if (valid) {
    return {
      ...meta,
      direction: sign,
      status: 'valid',
      score,
      tags,
      reason:
        sign === 1
          ? 'Fluxo comprador: corpos dominantes, pouco pavio contrário e inclinação estável.'
          : 'Fluxo vendedor: corpos dominantes, pouco pavio contrário e inclinação estável.',
    };
  }

  let reason = 'Momentum ainda misto; sem sequência limpa de força.';
  if (!slopeOk) reason = 'Inclinação inconsistente com a sequência de velas.';
  else if (!bodyOk) reason = 'Corpo médio abaixo de 62% — pressão insuficiente.';
  else if (!wickOk) reason = 'Pavio contrário grande nas velas de força.';
  return {
    ...meta,
    direction: sign,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ================================================================== *
 * LEITURAS DE ALTO NÍVEL
 * Passam pela MESMA engrenagem: qualificam estrutura, entram na
 * simulação ancorada no timeframe real, na leitura vela a vela e nos
 * filtros anti-armadilha. Nenhuma libera sinal sozinha.
 * ================================================================== */

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 4 — Retração/Rejeição em Zona Institucional e Cerco Curto
 * Zona = máxima/mínima recente (últimas 10 velas) ou muralha estrutural
 * de topo/fundo. Só vale com defesa na vela (pavio ≥ 35% do range ou
 * fechamento de volta para dentro). Corpo cheio rompendo a zona invalida.
 * ------------------------------------------------------------------ */
function strategyInstitutional(candles, ctx) {
  const meta = BASE('institutional', 'Zona Institucional e Cerco Curto', 'Zona Institucional');
  const n = candles.length;
  if (n < 18) {
    return { ...meta, reason: 'Aguardando velas para mapear as zonas de curto prazo e as muralhas.' };
  }

  const avg = Math.max(ctx.avgRange, 1e-9);
  const last = candles[n - 1];
  const local = candles.slice(-11, -1);
  const localHigh = Math.max(...local.map((c) => c.h));
  const localLow = Math.min(...local.map((c) => c.l));
  const nearestTo = (levels) =>
    levels.reduce(
      (best, price) => (Math.abs(last.c - price) < Math.abs(last.c - best) ? price : best),
      levels[0],
    );
  const upZone = nearestTo([localHigh, ctx.resistance].filter(Number.isFinite));
  const downZone = nearestTo([localLow, ctx.support].filter(Number.isFinite));
  const isWall = (zone) =>
    Math.abs(zone - ctx.resistance) < 1e-9 || Math.abs(zone - ctx.support) < 1e-9;
  const tapsAt = (zone) =>
    candles
      .slice(-5, -1)
      .filter((c) => Math.abs(c.h - zone) <= avg * 0.25 || Math.abs(c.l - zone) <= avg * 0.25)
      .length;

  const sides = [
    {
      label: 'topo',
      tradeDir: -1,
      zone: upZone,
      touched: last.h >= upZone - avg * 0.05 && last.c <= upZone + avg * 0.1,
      rejection: wickRatio(last, 'up'),
      closedBack: last.c <= upZone - avg * 0.05,
      fullBreak: direction(last) === 1 && last.c > upZone + avg * 0.1 && bodyRatio(last) >= 0.6,
      taps: tapsAt(upZone),
    },
    {
      label: 'fundo',
      tradeDir: 1,
      zone: downZone,
      touched: last.l <= downZone + avg * 0.05 && last.c >= downZone - avg * 0.1,
      rejection: wickRatio(last, 'down'),
      closedBack: last.c >= downZone + avg * 0.05,
      fullBreak: direction(last) === -1 && last.c < downZone - avg * 0.1 && bodyRatio(last) >= 0.6,
      taps: tapsAt(downZone),
    },
  ].filter((side) => Number.isFinite(side.zone));

  if (!sides.length) {
    return { ...meta, reason: 'Zonas de curto prazo ainda não mapeadas.' };
  }

  const broken = sides.find((side) => side.touched && side.fullBreak);
  if (broken) {
    return {
      ...meta,
      direction: -broken.tradeDir,
      status: 'invalid',
      score: 24,
      reason: `Zona de ${broken.label} rompida com corpo cheio — retração invalidada.`,
    };
  }

  const scoreOf = (side) => {
    let score = 52 + Math.min(side.taps, 3) * 5;
    if (side.rejection >= 0.35) score += 18 + Math.min(8, (side.rejection - 0.35) * 40);
    if (side.closedBack) score += 8;
    if (isWall(side.zone)) score += 4;
    return clamp(Math.round(score), 0, 97);
  };
  const tested = sides.filter((side) => side.touched);
  const pool = (tested.length ? tested : sides)
    .map((side) => ({ ...side, score: scoreOf(side) }))
    .sort((a, b) => b.score - a.score);
  const best = pool[0];

  if (!tested.length) {
    return {
      ...meta,
      direction: best.tradeDir,
      status: 'near',
      score: Math.min(best.score, MIN_PROBABILITY - 6),
      reason: `Preço se aproximando da zona de ${best.label}, sem toque efetivo.`,
    };
  }

  const defense = best.rejection >= 0.35 || best.closedBack;
  const tags = [];
  if (best.taps >= 2) tags.push('cerco curto na zona');
  if (best.rejection >= 0.35) tags.push('pavio de rejeição na zona');
  if (best.closedBack) tags.push('fechamento de volta para dentro');
  if (isWall(best.zone)) tags.push('muralha estrutural');

  if (defense) {
    return {
      ...meta,
      direction: best.tradeDir,
      status: 'valid',
      score: best.score,
      tags,
      reason: `Defesa da zona de ${best.label} com ${
        best.rejection >= 0.35 ? 'pavio de rejeição' : 'fechamento de volta para dentro'
      }${best.taps >= 2 ? ', após cerco curto' : ''}.`,
    };
  }

  return {
    ...meta,
    direction: best.tradeDir,
    status: 'near',
    score: Math.min(best.score, MIN_PROBABILITY - 6),
    tags,
    reason: 'Zona testada sem prova de defesa na vela atual.',
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 5 — Exaustão Estrutural com Amplitude Real
 * Movimento esticado + pavio contrário ≥ 1,3× o corpo + fechamento
 * contra o esticamento + amplitude maior que a média das 10 velas
 * anteriores. Vela morta ou sem força real não conta.
 * ------------------------------------------------------------------ */
function strategyStructural(candles, ctx) {
  const meta = BASE('structural', 'Exaustão Estrutural', 'Exaustão');
  const n = candles.length;
  if (n < 16) {
    return { ...meta, reason: 'Aguardando velas para medir a amplitude e o fôlego do movimento.' };
  }

  const avg = Math.max(ctx.avgRange, 1e-9);
  const last = candles[n - 1];
  const stretch = (last.c - ctx.emaNow) / avg;
  const moveDir =
    ctx.runUp >= 3 ? 1 : ctx.runDown >= 3 ? -1 : stretch >= 1.4 ? 1 : stretch <= -1.4 ? -1 : 0;
  if (!moveDir) {
    return { ...meta, reason: 'Sem movimento esticado para cima ou para baixo.' };
  }

  const run = moveDir === 1 ? ctx.runUp : ctx.runDown;
  const avgPrevRange = mean(candles.slice(-11, -1).map(range));
  const realAmplitude = range(last) > avgPrevRange;
  const bodySize = body(last);
  const oppWick = moveDir === 1 ? upperWick(last) : lowerWick(last);
  const wickDominant = oppWick > 0 && oppWick >= bodySize * 1.3;
  const closesAgainst = direction(last) === -moveDir;

  let score = 48 + Math.min(run, 6) * 3;
  score += Math.min(1, oppWick / Math.max(bodySize, avg * 0.05)) * 20;
  if (realAmplitude) score += 10;
  if (closesAgainst) score += 10;
  score = clamp(Math.round(score), 0, 97);

  const tags = [`corrida de ${Math.min(run, 9)} velas`];
  if (wickDominant) tags.push('pavio contrário dominante');
  if (realAmplitude) tags.push('amplitude acima da média');
  if (closesAgainst) tags.push('fechamento contra o esticamento');

  if (wickDominant && closesAgainst && realAmplitude) {
    return {
      ...meta,
      direction: -moveDir,
      status: 'valid',
      score,
      tags,
      reason: `Exaustão do movimento de ${moveDir === 1 ? 'alta' : 'baixa'} com pavio contrário ${
        bodySize > 1e-9 ? `${(oppWick / bodySize).toFixed(1)}x` : 'dominante'
      } o corpo, fechamento contra e amplitude real.`,
    };
  }

  let reason = 'Perda de fôlego sem pavio contrário dominante.';
  if (!realAmplitude) reason = 'Amplitude da vela abaixo da média — vela sem força real.';
  else if (!closesAgainst) reason = 'Pavio contrário presente, mas a vela não fechou contra o esticamento.';
  return {
    ...meta,
    direction: -moveDir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 6 — Engolfo de Confirmação com Contexto de Estrutura/Banda
 * A vela anterior precisa ser contrária e a atual engole todo o corpo
 * anterior. Só confirma dentro de contexto (zona, tendência ou banda),
 * sem estar presa, estourada fora das bandas ou contra muralha imediata.
 * ------------------------------------------------------------------ */
function strategyEngulf(candles, ctx) {
  const meta = BASE('engulf', 'Engolfo com Contexto', 'Engolfo');
  const n = candles.length;
  if (n < 14) {
    return { ...meta, reason: 'Aguardando velas para validar o engolfo com contexto.' };
  }

  const avg = Math.max(ctx.avgRange, 1e-9);
  const prev = candles[n - 2];
  const last = candles[n - 1];
  const dir = direction(last);
  if (!dir) {
    return { ...meta, status: 'near', score: 40, reason: 'Vela atual sem corpo direcional.' };
  }

  const prevOpposite = direction(prev) === -dir;
  const prevHigh = Math.max(prev.o, prev.c);
  const prevLow = Math.min(prev.o, prev.c);
  const engulfs =
    dir === 1
      ? last.o <= prevLow && last.c > prevHigh
      : last.o >= prevHigh && last.c < prevLow;
  const bodyBigger = body(last) > body(prev);
  const upperBand = ctx.emaNow + avg * 2.2;
  const lowerBand = ctx.emaNow - avg * 2.2;
  const outsideBand = last.c > upperBand || last.c < lowerBand;
  const bandReaction = prev.h >= upperBand || prev.l <= lowerBand;
  const dirty = bodyRatio(last) < 0.5 || range(last) < avg * 0.8;
  const wallAhead =
    dir === 1 ? ctx.distanceToResistance <= 0.35 : ctx.distanceToSupport <= 0.35;
  const nearZone = dir === 1 ? ctx.distanceToSupport <= 0.9 : ctx.distanceToResistance <= 0.9;
  const trendContext = ctx.trendDir === dir;
  const bandContext = bandReaction && !outsideBand;
  const context = nearZone || trendContext || bandContext;

  let score = 50 + bodyRatio(last) * 18;
  if (nearZone) score += 8;
  if (trendContext) score += 6;
  if (bandContext) score += 6;
  if (wallAhead) score -= 12;
  if (dirty) score -= 10;
  if (outsideBand) score -= 10;
  score = clamp(Math.round(score), 0, 97);

  const tags = ['engolfo de confirmação'];
  if (prevOpposite) tags.push('anterior contra a operação');
  if (trendContext && prevOpposite) tags.push('correção engolida');
  if (nearZone) tags.push('engolfo na zona');
  if (bandContext) tags.push('reação na banda');

  if (!engulfs) {
    return {
      ...meta,
      status: 'near',
      score: 42,
      reason: 'A vela atual não engole o corpo da anterior.',
    };
  }
  if (
    prevOpposite &&
    engulfs &&
    bodyBigger &&
    context &&
    !outsideBand &&
    !dirty &&
    !wallAhead
  ) {
    return {
      ...meta,
      direction: dir,
      status: 'valid',
      score,
      tags,
      reason: `Engolfo ${dir === 1 ? 'de alta' : 'de baixa'} confirmando ${
        nearZone ? 'reação na estrutura' : trendContext ? 'retomada da tendência' : 'reação na banda'
      }, com a anterior contra a operação.`,
    };
  }

  let reason = 'Engolfo sem contexto de estrutura/banda — gatilho isolado descartado.';
  if (!prevOpposite) reason = 'A vela anterior não é contrária à operação — engolfo não confirma virada.';
  else if (!bodyBigger) reason = 'Corpo do engolfo não supera o da vela anterior.';
  else if (wallAhead) reason = 'Engolfo contra muralha imediata — sem espaço para a projeção.';
  else if (dirty) reason = 'Engolfo preso/denso: corpo curto ou range abaixo da média.';
  else if (outsideBand) reason = 'Fechamento estourado fora das bandas de volatilidade.';
  return {
    ...meta,
    direction: dir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ================================================================== *
 * ESTRATÉGIAS OBJETIVAS — avaliadas no FECHAMENTO da vela
 * Funções puras: mesmas velas → mesma leitura. Entram no mesmo banco de
 * simulação, no mesmo consenso e nos mesmos filtros anti-armadilha das
 * estratégias iniciais. Quando refinam uma família existente, somam
 * qualidade à validação e à escolha da expiração sem duplicar sinal.
 * ================================================================== */

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 7 — Pullback em Tendência com EMA Dupla (9/21)
 * EMAs alinhadas e inclinadas, toque/proximidade na EMA 9 (ou entre a 9 e
 * a 21) e vela coerente ou rejeição na média. Simula 1, 2 e 3 velas.
 * ------------------------------------------------------------------ */
function strategyEmaPullback(candles, ctx) {
  const meta = BASE('emaPullback', 'Pullback com EMA Dupla 9/21', 'Pullback EMA');
  const n = candles.length;
  if (n < 32) return { ...meta, reason: 'Aguardando velas para alinhar as EMAs 9/21.' };

  const closes = candles.map((c) => c.c);
  const pair = emaPairAt(closes, ctx.avgRange, 9, 21);
  if (!pair) return { ...meta, reason: 'Histórico curto para as EMAs 9/21.' };

  const avg = Math.max(ctx.avgRange, 1e-9);
  const last = candles[n - 1];
  const alignedUp = pair.fast > pair.slow && pair.fastSlope > 0.02 && pair.slowSlope > 0.01;
  const alignedDown = pair.fast < pair.slow && pair.fastSlope < -0.02 && pair.slowSlope < -0.01;
  const dir = alignedUp ? 1 : alignedDown ? -1 : 0;
  if (!dir) {
    return { ...meta, reason: 'EMAs 9/21 sem alinhamento e inclinação na mesma direção.' };
  }

  const zoneTop = Math.max(pair.fast, pair.slow);
  const zoneBottom = Math.min(pair.fast, pair.slow);
  const touched =
    dir === 1
      ? last.l <= pair.fast + avg * 0.2 && last.h >= zoneBottom - avg * 0.35
      : last.h >= pair.fast - avg * 0.2 && last.l <= zoneTop + avg * 0.35;
  const between =
    dir === 1
      ? last.l <= pair.fast && last.c >= pair.slow - avg * 0.25
      : last.h >= pair.fast && last.c <= pair.slow + avg * 0.25;
  const coherent = direction(last) === dir;
  const rejection = dir === 1 ? wickRatio(last, 'down') >= 0.3 : wickRatio(last, 'up') >= 0.3;
  const extended =
    dir === 1 ? (last.c - pair.slow) / avg > 2.2 : (pair.slow - last.c) / avg > 2.2;
  const touchedZone = touched || between;

  let score = 54 + Math.min(Math.abs(pair.fastSlope), 0.6) * 22 + (ctx.trendStrength || 0) * 8;
  if (touchedZone) score += 10;
  if (between) score += 4;
  if (rejection) score += 9;
  if (coherent) score += 7;
  if (extended) score -= 10;
  score = clamp(Math.round(score), 0, 97);

  const tags = ['EMAs 9/21 alinhadas'];
  if (touchedZone) tags.push('toque na EMA 9');
  if (between) tags.push('entre EMA 9 e 21');
  if (rejection) tags.push('pavio de rejeição na média');
  if (coherent) tags.push('vela coerente com a tendência');

  if (touchedZone && (coherent || rejection) && !extended) {
    return {
      ...meta,
      direction: dir,
      status: 'valid',
      score,
      tags,
      reason: `Pullback na EMA dupla com ${
        rejection ? 'rejeição na média' : 'vela coerente'
      } na tendência de ${dir === 1 ? 'alta' : 'baixa'}.`,
    };
  }

  let reason = 'Preço sem toque na EMA 9 nem entre as EMAs.';
  if (extended) reason = 'Preço esticado da EMA 21 — pullback perdido.';
  else if (touchedZone) reason = 'Toque na média sem vela coerente nem rejeição.';
  return {
    ...meta,
    direction: dir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 8 — RSI(14) Extremo Filtrado por Contexto
 * Extremo em faixa lateral/não direcional ou correção a favor de tendência
 * forte. Contra tendência forte o extremo é correção, não reversão.
 * Simula 1, 2 e 3 velas.
 * ------------------------------------------------------------------ */
function strategyRsiExtreme(candles, ctx) {
  const meta = BASE('rsiExtreme', 'RSI(14) Extremo com Contexto', 'RSI Extremo');
  const n = candles.length;
  if (n < 30) return { ...meta, reason: 'Aguardando velas para o RSI(14).' };

  const rsi = lastRsi(candles.map((c) => c.c), 14);
  if (!Number.isFinite(rsi)) return { ...meta, reason: 'RSI indisponível neste cenário.' };

  const last = candles[n - 1];
  const dir = rsi <= 32 ? 1 : rsi >= 68 ? -1 : 0;
  if (!dir) {
    return { ...meta, reason: `RSI ${rsi.toFixed(1)} fora dos extremos — sem gatilho.` };
  }

  const strongTrend = (ctx.trendStrength || 0) >= 0.4 && ctx.trendDir !== 0;
  const withTrend = strongTrend && ctx.trendDir === dir;
  const againstTrend = strongTrend && ctx.trendDir === -dir;
  if (againstTrend) {
    return {
      ...meta,
      direction: dir,
      status: 'invalid',
      score: 28,
      reason: 'RSI em extremo contra tendência forte — correção não é reversão.',
    };
  }

  const confirmed =
    dir === 1
      ? direction(last) === 1 || wickRatio(last, 'down') >= 0.3
      : direction(last) === -1 || wickRatio(last, 'up') >= 0.3;
  const extreme = rsi <= 30 || rsi >= 70;
  const atZone =
    dir === 1
      ? (ctx.distanceToSupport ?? 9) <= 1.1
      : (ctx.distanceToResistance ?? 9) <= 1.1;

  let score = 50 + Math.min(24, Math.abs(rsi - 50) * 0.9);
  if (withTrend) score += 8;
  if (atZone) score += 6;
  if (confirmed) score += 8;
  score = clamp(Math.round(score), 0, 97);

  const tags = [`RSI ${rsi.toFixed(1)} em extremo`];
  if (withTrend) tags.push('correção a favor da tendência');
  if (atZone) tags.push('preço na zona extrema');
  if (confirmed) tags.push('vela de recuperação');

  if (extreme && confirmed) {
    return {
      ...meta,
      direction: dir,
      status: 'valid',
      score,
      tags,
      reason: `RSI ${rsi.toFixed(1)} ${
        withTrend ? 'em correção na tendência forte' : 'em faixa não direcional'
      } com vela de recuperação.`,
    };
  }

  let reason = 'Extremo de RSI sem vela de recuperação no fechamento.';
  if (!extreme) reason = `RSI ${rsi.toFixed(1)} ainda não está no extremo exigido (30/70).`;
  return {
    ...meta,
    direction: dir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 9 — Bandas de Bollinger (20, 2.0) + RSI
 * Reversão à média no toque/extrapolação da banda com recuperação na vela e
 * oscilador confirmando. Bandas abrindo com impulso forte invalidam.
 * Simula 1 e 2 velas.
 * ------------------------------------------------------------------ */
function strategyBollinger(candles, ctx) {
  const meta = BASE('bollinger', 'Bandas de Bollinger + RSI', 'Bollinger');
  const n = candles.length;
  if (n < 34) return { ...meta, reason: 'Aguardando velas para as bandas de 20 períodos.' };

  const closes = candles.map((c) => c.c);
  const band = bollingerAt(closes, 20, 2);
  const rsi = lastRsi(closes, 14);
  if (!band || !Number.isFinite(rsi)) {
    return { ...meta, reason: 'Bandas/RSI indisponíveis neste cenário.' };
  }

  const last = candles[n - 1];
  const dir = last.c <= band.lower ? 1 : last.c >= band.upper ? -1 : 0;
  if (!dir) {
    return { ...meta, reason: 'Fechamento dentro das bandas — sem toque para reversão.' };
  }

  const recovered =
    dir === 1
      ? last.c >= band.lower || wickRatio(last, 'down') >= 0.35
      : last.c <= band.upper || wickRatio(last, 'up') >= 0.35;
  const oscOk = dir === 1 ? rsi <= 42 : rsi >= 58;
  const impulseBreak =
    band.expanding && bodyRatio(last) >= 0.6 && direction(last) === dir;

  let score = 50 + Math.min(20, Math.abs(rsi - 50) * 0.8);
  if (recovered) score += 10;
  if (oscOk) score += 8;
  if (band.expanding) score -= 6;
  score = clamp(Math.round(score), 0, 97);

  const tags = [dir === 1 ? 'fechamento abaixo da banda inferior' : 'fechamento acima da banda superior'];
  if (recovered) tags.push('recuperação na vela');
  if (oscOk) tags.push('oscilador confirmando');

  if (impulseBreak) {
    return {
      ...meta,
      direction: dir,
      status: 'invalid',
      score: 26,
      reason: 'Bandas abrindo com impulso forte — rompimento, não reversão à média.',
    };
  }

  if (recovered && oscOk) {
    return {
      ...meta,
      direction: dir,
      status: 'valid',
      score,
      tags,
      reason: `Reversão à média na banda ${dir === 1 ? 'inferior' : 'superior'} com recuperação na vela e RSI ${rsi.toFixed(1)}.`,
    };
  }

  let reason = 'Toque na banda sem recuperação na vela.';
  if (!oscOk) reason = `RSI ${rsi.toFixed(1)} sem confirmação do oscilador para a reversão.`;
  return {
    ...meta,
    direction: dir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 10 — Rejeição por Pavio / Pin Bar em Exaustão
 * Ignora velas sem range/micro-velas. Pavio de rejeição ≥ 0,55 do range,
 * corpo ≤ 0,35 do range, fechamento na metade favorável e contexto de
 * topo/fundo local. Simula 1 e 2 velas.
 * ------------------------------------------------------------------ */
function strategyPinbar(candles, ctx) {
  const meta = BASE('pinbar', 'Pin Bar em Exaustão', 'Pin Bar');
  const n = candles.length;
  if (n < 20) return { ...meta, reason: 'Aguardando velas para mapear topo/fundo local.' };

  const avg = Math.max(ctx.avgRange, 1e-9);
  const last = candles[n - 1];
  const size = range(last);
  if (size < avg * 0.6) {
    return { ...meta, status: 'invalid', score: 12, reason: 'Vela sem range/micro-vela — ignorada.' };
  }

  const bodySize = body(last);
  const upW = upperWick(last);
  const lowW = lowerWick(last);
  const half = last.l + size * 0.5;
  const smallBody = bodySize <= size * 0.35;
  const longOk = lowW >= size * 0.55 && smallBody && last.c >= half;
  const shortOk = upW >= size * 0.55 && smallBody && last.c <= half;

  const local = candles.slice(-11, -1);
  const localLow = Math.min(...local.map((c) => c.l));
  const localHigh = Math.max(...local.map((c) => c.h));
  const bottomCtx = last.l <= localLow + avg * 0.35 || (ctx.distanceToSupport ?? 9) <= 1;
  const topCtx = last.h >= localHigh - avg * 0.35 || (ctx.distanceToResistance ?? 9) <= 1;

  const dir = longOk && bottomCtx ? 1 : shortOk && topCtx ? -1 : longOk ? 1 : shortOk ? -1 : 0;
  if (!dir) {
    return {
      ...meta,
      status: 'near',
      score: 34,
      reason: 'Vela sem pavio de rejeição ≥ 0,55 do range com corpo ≤ 0,35.',
    };
  }

  const wickFrac = dir === 1 ? lowW / size : upW / size;
  const context = dir === 1 ? bottomCtx : topCtx;
  let score = 48 + wickFrac * 34 + (1 - bodySize / size) * 10;
  if (context) score += 8;
  score = clamp(Math.round(score), 0, 97);

  const tags = [`pavio de ${Math.round(wickFrac * 100)}% do range`];
  if (smallBody) tags.push('corpo curto');
  if (context) tags.push(dir === 1 ? 'fundo local' : 'topo local');

  if (context) {
    return {
      ...meta,
      direction: dir,
      status: 'valid',
      score,
      tags,
      reason: `Pin bar de ${dir === 1 ? 'fundo' : 'topo'} com rejeição de ${Math.round(
        wickFrac * 100,
      )}% do range e corpo curto.`,
    };
  }

  return {
    ...meta,
    direction: dir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason: 'Pavio de rejeição fora de topo/fundo local — sem contexto de exaustão.',
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 11 — Engolfo de Impulso / Reversão
 * Vela oposta anterior engolida pela atual, com corpo maior e coerência de
 * contexto. Simula 1 e 2 velas.
 * ------------------------------------------------------------------ */
function strategyImpulseEngulf(candles, ctx) {
  const meta = BASE('impulseEngulf', 'Engolfo de Impulso', 'Engolfo de Impulso');
  const n = candles.length;
  if (n < 16) return { ...meta, reason: 'Aguardando velas para validar o engolfo de impulso.' };

  const avg = Math.max(ctx.avgRange, 1e-9);
  const prev = candles[n - 2];
  const last = candles[n - 1];
  const dir = direction(last);
  if (!dir) return { ...meta, status: 'near', score: 30, reason: 'Vela atual sem corpo direcional.' };

  const prevOpposite = direction(prev) === -dir;
  const prevHigh = Math.max(prev.o, prev.c);
  const prevLow = Math.min(prev.o, prev.c);
  const engulfs =
    dir === 1
      ? last.o <= prevLow && last.c > prevHigh
      : last.o >= prevHigh && last.c < prevLow;
  const impulse = body(last) >= body(prev) * 1.1 && bodyRatio(last) >= 0.55;
  const rangeOk = range(last) >= avg * 0.7;
  const nearZone =
    dir === 1 ? (ctx.distanceToSupport ?? 9) <= 1 : (ctx.distanceToResistance ?? 9) <= 1;
  const stuckAtBarrier = dir === 1 ? (ctx.distanceToResistance ?? 9) <= 0.3 : (ctx.distanceToSupport ?? 9) <= 0.3;
  const context = ctx.trendDir === dir || nearZone;

  let score = 52 + bodyRatio(last) * 22;
  if (nearZone) score += 8;
  if (ctx.trendDir === dir) score += 6;
  score = clamp(Math.round(score), 0, 97);

  const tags = ['engolfo de impulso'];
  if (prevOpposite) tags.push('anterior contra a operação');
  if (nearZone) tags.push('engolfo na zona');
  if (ctx.trendDir === dir) tags.push('engolfo a favor da tendência');

  if (prevOpposite && engulfs && impulse && rangeOk && context && !stuckAtBarrier) {
    return {
      ...meta,
      direction: dir,
      status: 'valid',
      score,
      tags,
      reason: `Engolfo de impulso ${dir === 1 ? 'de alta' : 'de baixa'} engolindo a vela contrária com corpo maior e contexto.`,
    };
  }

  let reason = 'Sem engolfo de impulso no fechamento.';
  if (!prevOpposite) reason = 'Vela anterior não é contrária — engolfo não indica reversão.';
  else if (!engulfs) reason = 'Engolfo não cobre todo o corpo da vela anterior.';
  else if (!impulse) reason = 'Corpo do engolfo sem impulso (≤ 1,1x a anterior ou < 55% do range).';
  else if (!context) reason = 'Engolfo sem coerência de contexto (tendência/zona).';
  else if (!rangeOk) reason = 'Range abaixo do normal — vela sem força real.';
  return {
    ...meta,
    direction: dir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}

/* ------------------------------------------------------------------ *
 * ESTRATÉGIA 12 — Rompimento de Micro-Estrutura
 * Fechamento acima/abaixo da máxima/mínima das X velas anteriores, com
 * corpo relevante, sem pavio bloqueando a continuação e sem retorno
 * imediato ao range. Simula 1, 2 e 3 velas.
 * ------------------------------------------------------------------ */
function strategyMicroBreak(candles, ctx) {
  const meta = BASE('microBreak', 'Rompimento de Micro-Estrutura', 'Micro-Estrutura');
  const n = candles.length;
  if (n < 20) return { ...meta, reason: 'Aguardando velas para desenhar a micro-estrutura.' };

  const avg = Math.max(ctx.avgRange, 1e-9);
  const last = candles[n - 1];
  const prior = candles.slice(-11, -1);
  const priorHigh = Math.max(...prior.map((c) => c.h));
  const priorLow = Math.min(...prior.map((c) => c.l));
  const width = (priorHigh - priorLow) / avg;
  const dir = last.c > priorHigh ? 1 : last.c < priorLow ? -1 : 0;

  if (!dir) {
    return { ...meta, reason: 'Fechamento dentro da micro-estrutura — sem rompimento.' };
  }

  const buffer = (dir === 1 ? last.c - priorHigh : priorLow - last.c) / avg;
  const bodyOk = bodyRatio(last) >= 0.55 && body(last) >= avg * 0.5;
  const wickOk =
    dir === 1 ? upperWick(last) <= range(last) * 0.35 : lowerWick(last) <= range(last) * 0.35;
  const liquid = range(last) >= avg * 0.7 && width >= 1.2;
  const notExtended = buffer <= 2.5;
  const stuckAtBarrier = dir === 1 ? (ctx.distanceToResistance ?? 9) <= 0.25 : (ctx.distanceToSupport ?? 9) <= 0.25;

  let score = 50 + Math.min(buffer, 1) * 22 + bodyRatio(last) * 14;
  if (wickOk) score += 6;
  if (ctx.trendDir === dir) score += 6;
  score = clamp(Math.round(score), 0, 97);

  const tags = ['rompimento de micro-estrutura'];
  if (wickOk) tags.push('sem pavio bloqueando');
  if (ctx.trendDir === dir) tags.push('a favor da inclinação');

  if (buffer >= 0.08 && bodyOk && wickOk && liquid && notExtended && !stuckAtBarrier) {
    return {
      ...meta,
      direction: dir,
      status: 'valid',
      score,
      tags,
      reason: `Rompimento ${dir === 1 ? 'acima da máxima' : 'abaixo da mínima'} das 10 velas anteriores com corpo relevante e sem pavio de bloqueio.`,
    };
  }

  let reason = 'Rompimento marginal — retorno imediato ao range.';
  if (!liquid) reason = 'Micro-estrutura comprimida/vela sem liquidez — rompimento descartado.';
  else if (!bodyOk) reason = 'Corpo do rompimento abaixo do relevante (55% do range).';
  else if (!wickOk) reason = 'Pavio grande bloqueando a continuação do rompimento.';
  else if (stuckAtBarrier) reason = 'Preço colado na barreira — sem espaço para sustentar a continuação.';
  else if (notExtended === false) reason = 'Fechamento muito esticado além da estrutura — entrada tardia.';
  return {
    ...meta,
    direction: dir,
    status: 'near',
    score: Math.min(score, MIN_PROBABILITY - 6),
    tags,
    reason,
  };
}
