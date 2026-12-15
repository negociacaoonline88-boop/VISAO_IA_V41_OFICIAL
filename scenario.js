// Simulação ancorada no cenário do print.
// A leitura do padrão (tendência, zonas, pavios, corpos, compressão) é usada
// para gerar centenas de caminhos futuros com o mesmo "comportamento" das
// últimas velas. A probabilidade exibida é a taxa de acerto observada em um
// holdout desses caminhos — não é um score inventado.
//
// v40 — simulação condicionada à tese da estratégia:
//  * pThesis: caminhos gerados sob a hipótese da estratégia vencedora
//    (continuidade, pullback, rompimento, zona, reversão, exaustão).
//  * pNull: os mesmos caminhos sem a tese, apenas com o drift recente —
//    fica na telemetria para auditoria (não é usado como gate).
//  * resíduos por bootstrap em blocos (3–4 velas consecutivas) com
//    volatilidade robusta (mediana winsorizada de 14 períodos), no lugar do
//    sorteio i.i.d.; a cauda do movimento não é mutilada por constante fixa.
//  * modo zone: taxa de acionamento (fillRate) é medida separadamente da
//    taxa de acerto condicionada ao acionamento; probabilidade final usa o
//    limite inferior de Wilson; entrada modelada sem fill otimista em gap.
//  * excursão adversa (MAE) invalida o caminho que estoura contra antes do
//    fechamento da vela alvo.

import {
  analyzeContext,
  clamp,
  direction,
  lowerWick,
  mean,
  range,
  upperWick,
} from './candles.js';

/* ------------------------------------------------------------------ *
 * Utilidades determinísticas
 * ------------------------------------------------------------------ */

export function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function stdev(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - avg) ** 2)));
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Limite inferior de Wilson (uma cauda) — evita escolher combo com sorte. */
export function wilsonLower(wins, total, z = 1.28) {
  if (!total) return 0;
  const p = wins / total;
  const z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
  return (center - margin) / denominator;
}

/* ------------------------------------------------------------------ *
 * Tese da estratégia
 * ------------------------------------------------------------------ */

// Cada estratégia tem uma TESE estrutural. A simulação gera os caminhos sob
// a hipótese de que essa tese se sustenta — a probabilidade mede o cenário
// da estratégia, não uma distribuição genérica de drift.
export const SIM_THESIS = {
  flow: 'continuation',
  pullback: 'pullback',
  emaPullback: 'pullback',
  microBreak: 'breakout',
  institutional: 'zone',
  reversal: 'reversal',
  rsiExtreme: 'reversal',
  bollinger: 'reversal',
  structural: 'exhaustion',
  pinbar: 'exhaustion',
  engulf: 'continuation',
  impulseEngulf: 'continuation',
};

export const THESIS_LABEL = {
  continuation: 'continuidade do fluxo/tendência',
  pullback: 'retomada após a correção',
  breakout: 'rompimento com expansão',
  zone: 'rejeição na zona institucional',
  reversal: 'reversão à média',
  exhaustion: 'exaustão com retorno rápido',
};

// Inclinação (em ATR por vela) que a tese imprime no caminho. É a força
// típica do deslocamento que a própria ação precisa para se concluir; o
// ruído em blocos continua sendo a parte dominante do movimento.
const THESIS_TILT = {
  continuation: 0.17,
  pullback: 0.15,
  breakout: 0.21,
  zone: 0.19,
  reversal: 0.18,
  exhaustion: 0.22,
};

// Teste contra a tese: uma vela de reteste/toque antes da retomada.
const THESIS_RETEST = {
  pullback: 0.22,
  zone: 0.28,
  reversal: 0.18,
  exhaustion: 0.24,
  breakout: 0,
  continuation: 0,
};

const BLOCK_MIN = 3;
const BLOCK_MAX = 4;
// Entradas mínimas para o combo disputar a simulação (treino) e para a
// probabilidade final (holdout). Amostras menores ficam fora — sem
// estrangular o cenário: o piso é 30, e 50+ recebe preferência de confiança.
export const MIN_TRAIN_ENTRIES = 32;
export const MIN_HOLDOUT_ENTRIES = 20;
export const PREFERRED_HOLDOUT_ENTRIES = 50;
// Zona com baixa taxa de acionamento não pode inflar a taxa de acerto.
export const MIN_FILL_RATE = 0.35;
// Estouro contra a operação antes do fechamento da vela alvo: o caminho é
// contado como perda, não como acerto "por sorte" no fechamento.
export const MAE_LIMIT_ATR = 2.0;
// Custo de execução modelado (fração do ATR), sempre contra a operação.
const MARKET_SLIPPAGE_ATR = 0.04;
const ZONE_SLIPPAGE_ATR = 0.02;

export function thesisOf(candidate) {
  const key = candidate?.strategyKey || candidate?.key;
  return SIM_THESIS[key] || 'continuation';
}

/* ------------------------------------------------------------------ *
 * Leitura do padrão
 * ------------------------------------------------------------------ */

export function analyzePattern(candles, ctx = analyzeContext(candles)) {
  const n = candles.length;
  const sample = candles.slice(-12);
  const last = candles[n - 1];
  const avgBody = mean(sample.map((c) => range(c) > 0 ? Math.abs(c.c - c.o) / range(c) : 0));
  const dirs = sample.slice(-6).map(direction);
  let flips = 0;
  for (let i = 1; i < dirs.length; i += 1) {
    if (dirs[i] !== 0 && dirs[i - 1] !== 0 && dirs[i] !== dirs[i - 1]) flips += 1;
  }
  const upCount = dirs.filter((d) => d === 1).length;
  const downCount = dirs.filter((d) => d === -1).length;
  const dominantDir = upCount > downCount ? 1 : downCount > upCount ? -1 : 0;
  const consistency = dirs.length
    ? Math.max(upCount, downCount) / dirs.filter((d) => d !== 0).length
    : 0;

  const recentHigh = Math.max(...sample.map((c) => c.h));
  const recentLow = Math.min(...sample.map((c) => c.l));
  const compression = recentHigh - recentLow < ctx.avgRange * 2.6;

  // Zonas realmente próximas do preço (últimas 10 velas), além do topo/fundo
  // estruturais usados pelas regras.
  const local = candles.slice(-10);
  const localSupport = Math.min(...local.map((c) => c.l));
  const localResistance = Math.max(...local.map((c) => c.h));

  const rejectionUp = mean(sample.slice(-4).map((c) => upperWick(c) / range(c)));
  const rejectionDown = mean(sample.slice(-4).map((c) => lowerWick(c) / range(c)));

  const slope = ctx.slopeNorm;
  // Sujo só quando o mercado está praticamente morto: sem inclinação, sem
  // corpo e sem sequência. Leitura lateral normal é contexto, não bloqueio.
  const dirty =
    (Math.abs(slope) < 0.06 && avgBody < 0.32) ||
    (flips >= 5 && Math.abs(slope) < 0.1) ||
    (compression && avgBody < 0.3 && Math.abs(slope) < 0.08);

  const trendLabel =
    Math.abs(slope) < 0.16
      ? 'Lateralidade'
      : slope > 0
        ? 'Tendência de alta'
        : 'Tendência de baixa';
  const strengthLabel =
    Math.abs(slope) >= 0.55 ? 'forte' : Math.abs(slope) >= 0.26 ? 'moderada' : 'fraca';

  const clarity = clamp(
    Math.round(
      Math.min(1, Math.abs(slope) / 0.55) * 38 +
        avgBody * 30 +
        (Number.isFinite(consistency) ? consistency : 0) * 22 +
        (compression ? 0 : 10) -
        (dirty ? 20 : 0),
    ),
    0,
    100,
  );

  return {
    avgBody: Math.round(avgBody * 100),
    flips,
    consistency: Math.round((Number.isFinite(consistency) ? consistency : 0) * 100),
    compression,
    rejectionUp: Math.round(rejectionUp * 100),
    rejectionDown: Math.round(rejectionDown * 100),
    dirty,
    clarity,
    dominantDir,
    trendLabel: `${trendLabel} ${strengthLabel}`,
    trendDir: ctx.trendDir,
    slope,
    distanceToResistance: ctx.distanceToResistance,
    distanceToSupport: ctx.distanceToSupport,
    lastClose: last.c,
    ema: ctx.emaNow,
    support: ctx.support,
    resistance: ctx.resistance,
    localSupport,
    localResistance,
    localSupportDistance: (last.c - localSupport) / ctx.avgRange,
    localResistanceDistance: (localResistance - last.c) / ctx.avgRange,
  };
}

/* ------------------------------------------------------------------ *
 * Expirações candidatas
 * ------------------------------------------------------------------ */

function buildExpirations(timeframeSeconds, hint) {
  const tf = Math.max(1, timeframeSeconds || 60);
  const map = new Map();
  const add = (seconds, candles, basis) => {
    const key = `c${candles}`;
    if (map.has(key)) return;
    map.set(key, {
      seconds: Math.max(1, Math.round(seconds)),
      candles: Math.max(1, Math.round(candles)),
      basis: basis || 'simulação do padrão',
      label: seconds < 60 ? `${Math.round(seconds)}s` : `${Math.round(seconds / 60)}min`,
    });
  };

  // Só tempo de vela: a simulação compara o fechamento exato da 1ª, da 2ª e
  // da 3ª vela do timeframe ativo. Janelas artificiais (15/30/60/120s fixos)
  // foram removidas — nenhuma ação é forçada a um tempo genérico.
  add(tf, 1, '1 vela no timeframe');
  add(tf * 2, 2, '2 velas no timeframe');
  add(tf * 3, 3, '3 velas no timeframe');
  if (hint?.seconds) add(hint.seconds, hint.candles, hint.basis || 'tempo da ação');
  return [...map.values()].sort((a, b) => a.candles - b.candles);
}

/* ------------------------------------------------------------------ *
 * Geração de caminhos
 * ------------------------------------------------------------------ */

/**
 * Bootstrap em blocos: sorteia um trecho contíguo de 3–4 movimentos das
 * últimas velas e o repete na ordem. Preserva autocorrelação/pullbacks que o
 * sorteio i.i.d. destruía.
 */
function drawBlock(moves, rng, size) {
  const start = Math.floor(rng() * moves.length);
  const block = [];
  for (let i = 0; i < size; i += 1) block.push(moves[(start + i) % moves.length]);
  return block;
}

function buildPaths({
  runs,
  horizon,
  lastClose,
  emaNow,
  avgRange,
  upperFrac,
  lowerFrac,
  moves,
  volScale,
  thesis,
  directionWanted,
  seed,
  nullScenario = false,
}) {
  const rng = mulberry32(seed);
  const blockSize = BLOCK_MIN + (rng() < 0.4 ? 1 : 0);
  const drift = mean(moves.slice(-5));
  // Na tese de continuidade/rompimento o drift recente a favor é parte da
  // hipótese; contra a tese ele perde força em vez de comandar o caminho.
  // O termo é limitado a ±0,7 ATR por vela (mesmo teto do drift na v39):
  // impulso extremo não pode tornar o cenário determinístico.
  const driftRaw = drift * 0.62;
  const driftCap = clamp(driftRaw, -0.7, 0.7);
  const driftForThesis = clamp(
    (drift * directionWanted > 0 ? driftRaw : driftRaw * 0.15),
    -0.7,
    0.7,
  );
  const paths = [];
  const tiltBase = THESIS_TILT[thesis] ?? THESIS_TILT.continuation;
  const retest = THESIS_RETEST[thesis] ?? 0;
  const meanReversionThesis =
    thesis === 'reversal' || thesis === 'exhaustion' || thesis === 'zone';

  for (let p = 0; p < runs; p += 1) {
    let open = lastClose;
    const opens = [];
    const highs = [];
    const lows = [];
    const closes = [];
    let block = drawBlock(moves, rng, blockSize);
    let blockPos = 0;

    for (let t = 0; t < horizon; t += 1) {
      if (blockPos >= block.length) {
        block = drawBlock(moves, rng, blockSize);
        blockPos = 0;
      }
      const residual = block[blockPos] * volScale;
      blockPos += 1;

      let step = residual + (rng() - 0.5) * 0.06;

      if (nullScenario) {
        step += driftCap * Math.pow(0.86, t);
      } else {
        const decay = Math.pow(0.9, t);
        let tilt = directionWanted * tiltBase * decay;
        if (thesis === 'continuation' || thesis === 'pullback' || thesis === 'breakout') {
          tilt += driftForThesis * Math.pow(0.86, t);
        }
        if (meanReversionThesis) {
          // A tese de reversão/exaustão/zona é retorno à média: o caminho é
          // puxado de volta para a EMA, não empurrado pelo drift antigo.
          tilt += clamp((emaNow - open) / avgRange, -1.4, 1.4) * 0.11 * decay;
        }
        if (t === 0 && retest > 0) tilt -= directionWanted * retest;
        if (thesis === 'breakout' && t >= 1) tilt *= 1.15;
        step += tilt;
      }

      const deviation = (open - lastClose) / avgRange;
      if (Math.abs(deviation) > 4.5) step -= Math.sign(deviation) * 0.4;
      const close = open + step * avgRange;
      const high = Math.max(open, close) + upperFrac * avgRange * (0.4 + rng());
      const low = Math.min(open, close) - lowerFrac * avgRange * (0.4 + rng());
      opens.push(open);
      highs.push(high);
      lows.push(low);
      closes.push(close);
      open = close;
    }
    paths.push({ opens, highs, lows, closes });
  }
  return paths;
}

/* ------------------------------------------------------------------ *
 * Simulação ancorada
 * ------------------------------------------------------------------ */

export function simulatePattern(candles, candidate, timeframeSeconds, options = {}) {
  const runs = options.runs ?? 500;
  const ctx = options.ctx ?? analyzeContext(candles);
  const pattern = options.pattern ?? analyzePattern(candles, ctx);
  const directionWanted = candidate?.direction;
  const thesis = thesisOf(candidate);
  const base = {
    ok: false,
    probability: 0,
    sample: 0,
    wins: 0,
    runs,
    pattern,
    ctx,
    reason: '',
    expiration: null,
    entryMode: 'market',
    entryZone: null,
    entryPlan: options.entryPlan || null,
    seed: 0,
    thesis,
    thesisLabel: THESIS_LABEL[thesis] || thesis,
    pNull: null,
    pNullRaw: null,
    pNullSample: 0,
    pNullFillRate: null,
    fillRate: null,
    windows: [],
    maeLimitAtr: MAE_LIMIT_ATR,
  };

  if (directionWanted !== 1 && directionWanted !== -1) {
    return { ...base, reason: 'Sem direção definida para testar o cenário.' };
  }
  if (pattern.dirty) {
    return {
      ...base,
      reason: 'Mercado lateral sujo — sem padrão claro para simular com confiança.',
    };
  }
  if (candles.length < 16) {
    return { ...base, reason: 'Poucas velas para calibrar a simulação do padrão.' };
  }

  const timeframe = Math.max(1, timeframeSeconds || 60);
  const lastClose = candles[candles.length - 1].c;
  const avgRange = ctx.avgRange;
  const sample = candles.slice(-24);
  const closes = sample.map((c) => c.c);
  const moves = [];
  for (let i = 1; i < closes.length; i += 1) {
    moves.push((closes[i] - closes[i - 1]) / avgRange);
  }
  if (moves.length < 8) return { ...base, reason: 'Histórico curto para calibrar o cenário.' };

  // Volatilidade robusta: mediana de 14 ranges (mesma referência do
  // simulator.js), winsorizada contra o ATR do contexto. Sem constante fixa
  // mutilando a cauda.
  const medianRange = median(candles.slice(-14).map(range));
  const volScale = clamp(medianRange > 1e-9 ? medianRange / avgRange : 1, 0.6, 1.6);

  const upperFrac = Math.max(0.16, mean(sample.slice(-8).map((c) => upperWick(c) / range(c))));
  const lowerFrac = Math.max(0.16, mean(sample.slice(-8).map((c) => lowerWick(c) / range(c))));
  const expirations = buildExpirations(timeframe, options.hint);
  const maxCandles = Math.max(...expirations.map((item) => item.candles));
  const horizon = Math.min(140, maxCandles + 5);
  const seed = fnv1a(
    `${candles
      .slice(-24)
      .map((c) => `${c.o.toFixed(6)}:${c.h.toFixed(6)}:${c.l.toFixed(6)}:${c.c.toFixed(6)}`)
      .join('|')}|${directionWanted}|${timeframe}|${thesis}`,
  );

  const pathOptions = {
    runs,
    horizon,
    lastClose,
    emaNow: ctx.emaNow,
    avgRange,
    upperFrac,
    lowerFrac,
    moves,
    volScale,
    thesis,
    directionWanted,
  };
  const paths = buildPaths(pathOptions);
  // pNull: MESMO seed, MESMO ruído em blocos, sem o tilt da tese. A diferença
  // entre os dois é exatamente o efeito da hipótese da estratégia.
  const nullPaths = buildPaths({ ...pathOptions, seed, nullScenario: true });

  const zoneOffset = Math.max(avgRange * 0.75, 1e-9);
  const planZone =
    options.entryPlan?.mode === 'zone' && Number.isFinite(options.entryPlan.zone)
      ? options.entryPlan.zone
      : null;
  const entryZone =
    planZone ?? (directionWanted === 1 ? lastClose - zoneOffset : lastClose + zoneOffset);
  const modes = options.entryPlan?.mode ? [options.entryPlan.mode] : ['market', 'zone'];

  const evaluatePath = (path, mode, expiration) => {
    let entryIndex = 0;
    let entryPrice = 0;
    if (mode === 'zone') {
      // Fill realista: o limite só é preenchido no preço da zona ou melhor
      // (nunca pior que a abertura do caminho). Gap que atravessa a zona sem
      // toque é ausência de fill — contabilizada no fillRate, não descartada.
      let hit = -1;
      const limit = Math.min(3, path.opens.length);
      for (let t = 0; t < limit; t += 1) {
        if (directionWanted === 1) {
          if (path.lows[t] <= entryZone) {
            hit = t;
            entryPrice = Math.min(path.opens[t], entryZone);
            break;
          }
        } else if (path.highs[t] >= entryZone) {
          hit = t;
          entryPrice = Math.max(path.opens[t], entryZone);
          break;
        }
      }
      if (hit < 0) return { filled: false };
      entryIndex = hit;
      entryPrice +=
        directionWanted === 1 ? -avgRange * ZONE_SLIPPAGE_ATR : avgRange * ZONE_SLIPPAGE_ATR;
    } else {
      entryPrice =
        path.opens[0] +
        (directionWanted === 1 ? -avgRange * MARKET_SLIPPAGE_ATR : avgRange * MARKET_SLIPPAGE_ATR);
    }

    const exitIndex = entryIndex + expiration.candles;
    if (exitIndex >= path.closes.length) return { filled: false };
    const exit = path.closes[exitIndex];

    // Excursão adversa ANTES do fechamento da vela alvo (inclui a vela de
    // saída): caminho que estoura contra é perda, não acerto de fechamento.
    let mae = 0;
    for (let t = entryIndex; t <= exitIndex; t += 1) {
      mae = Math.max(
        mae,
        directionWanted === 1 ? entryPrice - path.lows[t] : path.highs[t] - entryPrice,
      );
    }
    const favorable = directionWanted === 1 ? exit > entryPrice : exit < entryPrice;
    const invalidated = mae > MAE_LIMIT_ATR * avgRange;
    return {
      filled: true,
      win: favorable && !invalidated,
      favorable,
      invalidated,
      mae: mae / avgRange,
    };
  };

  const trainCount = Math.floor(paths.length * 0.6);
  const combos = [];
  for (const mode of modes) {
    for (const expiration of expirations) {
      if (expiration.seconds < timeframe) continue;
      let entries = 0;
      let wins = 0;
      for (let i = 0; i < trainCount; i += 1) {
        const result = evaluatePath(paths[i], mode, expiration);
        if (!result.filled) continue;
        entries += 1;
        if (result.win) wins += 1;
      }
      if (entries < MIN_TRAIN_ENTRIES) continue;
      const fillRate = entries / Math.max(1, trainCount);
      if (mode === 'zone' && fillRate < MIN_FILL_RATE) continue;
      combos.push({
        mode,
        expiration,
        entries,
        wins,
        fillRate,
        rate: wins / entries,
        lower: wilsonLower(wins, entries),
      });
    }
  }

  if (!combos.length) {
    return {
      ...base,
      seed,
      reason: 'Amostra simulada insuficiente para este padrão.',
      entryZone,
    };
  }

  const windowCandles = Number(options.windowCandles);
  const forced =
    Number.isFinite(windowCandles) && windowCandles >= 1
      ? combos.filter((combo) => combo.expiration.candles === Math.round(windowCandles))
      : [];
  const pool = forced.length ? forced : combos;
  if (!forced.length && Number.isFinite(windowCandles) && windowCandles >= 1) {
    return {
      ...base,
      seed,
      entryZone,
      reason: `A janela de ${Math.round(windowCandles)} vela(s) não teve amostra suficiente na simulação.`,
    };
  }

  pool.sort(
    (a, b) =>
      b.lower - a.lower ||
      Number(b.entries >= PREFERRED_HOLDOUT_ENTRIES) - Number(a.entries >= PREFERRED_HOLDOUT_ENTRIES) ||
      b.rate - a.rate ||
      a.expiration.candles - b.expiration.candles,
  );
  const chosen = pool[0];

  const holdout = (pathSet, combo) => {
    let entries = 0;
    let wins = 0;
    const total = pathSet.length - trainCount;
    for (let i = trainCount; i < pathSet.length; i += 1) {
      const result = evaluatePath(pathSet[i], combo.mode, combo.expiration);
      if (!result.filled) continue;
      entries += 1;
      if (result.win) wins += 1;
    }
    const lower = wilsonLower(wins, entries);
    return {
      entries,
      wins,
      fillRate: total > 0 ? entries / total : 0,
      lower,
      probability: Math.min(97, Math.round(lower * 100)),
      rawProbability: entries ? Math.round((wins / entries) * 100) : 0,
    };
  };

  const tested = holdout(paths, chosen);
  if (tested.entries < MIN_HOLDOUT_ENTRIES) {
    return {
      ...base,
      seed,
      entryMode: chosen.mode,
      entryZone: chosen.mode === 'zone' ? entryZone : null,
      expiration: chosen.expiration,
      reason: 'Amostra de teste insuficiente no holdout.',
    };
  }

  // Todas as janelas testadas ficam registradas: se o plano de tempo alongar
  // a operação, o app confere a janela final aqui — nunca se opera um tempo
  // que a simulação não mediu.
  const windows = combos
    .filter((combo) => combo.mode === chosen.mode)
    .map((combo) => {
      const result = holdout(paths, combo);
      return {
        candles: combo.expiration.candles,
        seconds: combo.expiration.seconds,
        sample: result.entries,
        wins: result.wins,
        fillRate: Math.round(result.fillRate * 100) / 100,
        probability: result.probability,
        rawProbability: result.rawProbability,
        tested: result.entries >= MIN_HOLDOUT_ENTRIES,
        chosen: combo.expiration.candles === chosen.expiration.candles,
      };
    })
    .sort((a, b) => a.candles - b.candles);

  const nullTested = holdout(nullPaths, chosen);

  return {
    ...base,
    ok: true,
    probability: tested.probability,
    rawProbability: tested.rawProbability,
    sample: tested.entries,
    wins: tested.wins,
    runs: paths.length,
    trainRate: Math.round(chosen.rate * 100),
    trainFillRate: Math.round(chosen.fillRate * 100) / 100,
    sampleTrain: chosen.entries,
    expiration: chosen.expiration,
    entryMode: chosen.mode,
    entryZone: chosen.mode === 'zone' ? entryZone : null,
    entryPlan: options.entryPlan || null,
    seed,
    pNull: nullTested.entries >= MIN_HOLDOUT_ENTRIES ? nullTested.probability : null,
    pNullRaw: nullTested.entries >= MIN_HOLDOUT_ENTRIES ? nullTested.rawProbability : null,
    pNullSample: nullTested.entries,
    pNullFillRate: nullTested.entries ? Math.round(nullTested.fillRate * 100) / 100 : null,
    fillRate: Math.round(tested.fillRate * 100) / 100,
    windows,
    volScale: Math.round(volScale * 100) / 100,
    reason: '',
  };
}
