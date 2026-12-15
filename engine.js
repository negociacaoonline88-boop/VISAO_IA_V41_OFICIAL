import { backtestStrategies } from './backtest.js';
import {
  MIN_PROBABILITY,
  OBJECTIVE_KEYS,
  STRATEGY_FAMILY,
  STRATEGY_REGIMES,
  runStrategies,
} from './strategies.js';
import { analyzePattern, simulatePattern } from './scenario.js';
import {
  BEHAVIOR_LABEL,
  STRATEGY_ACTION,
  STRATEGY_BEHAVIOR,
  closeLabel,
  planOperation,
} from './timing.js';
import {
  analyzePriceAction,
  entryPlanForStrategy,
  professionalTraderApproval,
  trendAgrees,
} from './priceAction.js';
import { analyzeCandleSet, MIN_CONFLUENCE_SCORE } from './candleSet.js';

const MIN_CANDLES = 12;
// O banco comparativo precisa de velas fechadas suficientes para não ser
// ruído: abaixo disso o peso dele na escolha da estratégia é zero.
const MIN_BANK_CANDLES = 40;
const WAIT_TITLE = 'AGUARDAR — Cenário sem oportunidade clara.';
// Pilar com relevância abaixo deste peso não trava a operação: ele é
// registrado como fora de contexto, não como divergência.
const PILLAR_BLOCK_WEIGHT = 0.5;
// Mesmo com critérios fora de contexto, o alinhamento ponderado precisa ser
// alto — várias discordâncias leves continuam segurando o sinal.
const MIN_AGREEMENT = 0.62;
// Análise feita depois de um intervalo longo entre operações exige mais
// corroboração — nunca pausa nem bloqueio por resultado anterior.
const IDLE_STRICT_MS = 15 * 60 * 1000;
const IDLE_MIN_AGREEMENT = 0.66;

// Estratégia vencedora → família de leitura vela a vela equivalente.
const SETUP_BY_STRATEGY = {
  pullback: 'pullback',
  emaPullback: 'pullback',
  reversal: 'rejection',
  rsiExtreme: 'rejection',
  bollinger: 'rejection',
  flow: 'continuity',
  microBreak: 'continuity',
  institutional: 'institutional',
  structural: 'structural',
  pinbar: 'structural',
  engulf: 'engulf',
  impulseEngulf: 'engulf',
};

// Quando a estratégia vencedora já confirmou a evidência, a leitura
// complementar equivalente é conferência — não requisito duplicado.
const DUPLICATE_TAGS = {
  pullback: ['confirmação de retomada'],
  flow: ['corpo dominante'],
  reversal: ['engolfo de perda de força', 'pavio de rejeição'],
  institutional: ['rejeição na zona institucional', 'zona institucional recuperada'],
  structural: ['rompimento estrutural', 'exaustão confirmada'],
  engulf: ['engolfo de confirmação'],
  emaPullback: ['toque na EMA 9', 'entre EMA 9 e 21'],
  rsiExtreme: ['vela de recuperação'],
  bollinger: ['recuperação na vela'],
  pinbar: ['corpo curto'],
  impulseEngulf: ['engolfo de impulso'],
  microBreak: ['rompimento de micro-estrutura'],
};

// Uma família conceitual = uma tese. Estratégias da mesma família (ex.:
// pullback clássico e pullback com EMA 9/21) não geram sinais duplicados: a
// melhor representante entra no consenso e as demais refinam a leitura e a
// escolha da expiração. Direções opostas dentro da família descartam o grupo.
function dedupeByFamily(structural) {
  const families = new Map();
  for (const result of structural) {
    const family = STRATEGY_FAMILY[result.key] || result.key;
    if (!families.has(family)) families.set(family, []);
    families.get(family).push(result);
  }
  const conflicts = [];
  const pool = [];
  for (const [family, group] of families) {
    const directions = new Set(group.map((item) => item.direction));
    if (directions.size > 1) {
      conflicts.push(family);
      continue;
    }
    const sorted = [...group].sort((a, b) => b.score - a.score);
    const lead = sorted[0];
    const refined = sorted.slice(1);
    pool.push({
      ...lead,
      family,
      siblings: refined.map((item) => item.key),
      tags: [...new Set([...(lead.tags || []), ...refined.flatMap((item) => item.tags || [])])],
    });
  }
  return { pool, conflicts };
}

// Melhor entrada do banco para a estratégia — a própria ou, quando ela ainda
// não tem amostra, a da mesma família (o refino conceitual).
function bankEntryFor(result, bank) {
  if (!bank) return null;
  const exact = bank.entries.find((entry) => entry.key === result.key && entry.eligible);
  if (exact) return exact;
  const family = STRATEGY_FAMILY[result.key] || result.key;
  return (
    bank.entries
      .filter((entry) => entry.eligible && entry.family === family)
      .sort((a, b) => b.score - a.score)[0] || null
  );
}

/**
 * Justificativa de trader para o tempo da operação: por que ESTA ação precisa
 * exatamente desse número de velas, com a evidência do banco comparativo.
 */
function operationTimingText({ winner, timing, bankEntry, regime }) {
  const action = timing.action || STRATEGY_ACTION[winner.key] || winner.label;
  const evidence = bankEntry
    ? `No banco comparativo, ${bankEntry.samples} sinais iguais a este fecharam em ${
        timing.candles
      } ${timing.candles === 1 ? 'vela' : 'velas'} com ${Math.round(bankEntry.rate * 100)}% de acerto (recente ${
        Math.round(bankEntry.recentRate * 100)
      }%, líquido ${bankEntry.net}, margem média ${bankEntry.avgMargin} ATR, excursão adversa ${bankEntry.adverse} ATR) no regime ${regime.label}.`
    : `Sem amostra própria suficiente, a regra da ação define ${timing.candles} ${
        timing.candles === 1 ? 'vela' : 'velas'
      } até o fechamento da vela alvo.`;
  const why =
    timing.behavior === 'reaction'
      ? 'É o tempo da rejeição aparecer e fechar na vela de reação: cortar antes expira no meio do pavio, cortar depois entrega o retorno que já aconteceu.'
      : 'É o fôlego necessário para o preço percorrer o trajeto do pullback/rompimento sem ser cortado no meio do caminho nem expirar depois de o movimento já ter acontecido.';
  return `${action}: ${evidence} ${why} Expiração: ${timing.candles} ${
    timing.candles === 1 ? 'vela' : 'velas'
  } (${timing.seconds}s) até o fechamento exato às ${closeLabel(timing.closeAt)}.`;
}

export function scenarioText(ctx) {
  if (!ctx) return '—';
  const slope = ctx.slopeNorm;
  const abs = Math.abs(slope);
  const base = abs < 0.16 ? 'Lateralidade' : slope > 0 ? 'Alta' : 'Baixa';
  const strength = abs >= 0.55 ? 'forte' : abs >= 0.26 ? 'moderada' : 'fraca';
  const zone =
    ctx.distanceToResistance <= 0.32
      ? ' · na resistência'
      : ctx.distanceToSupport <= 0.32
        ? ' · no suporte'
        : '';
  return `${base} ${strength} · inclinação ${slope >= 0 ? '+' : ''}${slope.toFixed(2).replace('.', ',')}${zone}`;
}

/**
 * Tempo mínimo que a AÇÃO da estratégia custa: rejeição/resposta imediata mira
 * o fechamento da vela de reação (1 vela); deslocamento/continuação precisa de
 * 2 velas completas. É apenas o piso — o banco comparativo substitui esse
 * tempo pelo que de fato venceu naquele desenho de velas.
 */
export function computeExpiration(strategy, timeframeSeconds) {
  const tf = Math.max(1, Math.round(Number(timeframeSeconds) || 60));
  const behavior = STRATEGY_BEHAVIOR[strategy?.key] || 'continuation';
  const candles = behavior === 'reaction' ? 1 : 2;
  return {
    seconds: tf * candles,
    candles,
    basis: `${STRATEGY_ACTION[strategy?.key] || 'leitura técnica'}: ${candles} ${
      candles === 1 ? 'vela' : 'velas'
    } até o fechamento exato da vela alvo`,
  };
}

/**
 * Motor de decisão: as 6 estratégias só qualificam ESTRUTURA. A probabilidade
 * final vem de uma simulação Monte Carlo ancorada nas velas reais do cenário
 * (print ou série viva), com holdout para não escolher o resultado por sorte.
 */
export function evaluate(candles, timeframeSeconds = 60, options = {}) {
  if (!Array.isArray(candles) || candles.length < MIN_CANDLES) {
    return {
      ready: false,
      ctx: null,
      results: [],
      blocks: [],
      signal: null,
      candidate: null,
      pattern: null,
      simulation: null,
      waitReason: 'Aguardando velas suficientes para o motor.',
    };
  }

  const { ctx, results, regime } = runStrategies(candles);
  const blocks = results.filter((r) => r.block).map((r) => r.block);
  const blockedDirections = new Set(blocks.map((b) => b.direction));
  const pattern = analyzePattern(candles, ctx);
  const priceAction = analyzePriceAction(candles, ctx);
  const candleSetBase = analyzeCandleSet(candles, ctx, { tradeDir: 0 });
  const visionSource = options.vision || null;
  const visionConfidence =
    visionSource?.confidence ??
    Math.round(((pattern.clarity || 0) + (priceAction.clarity || 0)) / 2);
  const visionOk = visionSource
    ? visionSource.confidence >= 55 &&
      (visionSource.count ?? candles.length) >= 12 &&
      !pattern.dirty
    : pattern.clarity >= 45 && priceAction.clarity >= 40 && !pattern.dirty;
  const vision = {
    source: visionSource ? 'print' : 'simulação',
    confidence: visionConfidence,
    ok: visionOk,
    summary: pattern.trendLabel,
  };
  const base = {
    ready: true,
    ctx,
    regime,
    results,
    blocks,
    signal: null,
    candidate: [...results].sort((a, b) => b.score - a.score)[0] || null,
    pattern,
    priceAction,
    candleSet: candleSetBase,
    vision,
    entryPlan: null,
    simulation: null,
    bank: null,
    ranking: [],
    motivoFiltro: '',
    waitReason: '',
  };

  // Cenário travado/sujo: nenhuma estratégia — inicial ou nova — força sinal.
  if (!regime.tradeable) {
    return {
      ...base,
      motivoFiltro: `regime ${regime.label}: ${regime.reason}`,
      waitReason: `${WAIT_TITLE} Cenário ${regime.label} — ${regime.reason} O motor exerce o direito de não operar até surgir oportunidade real.`,
    };
  }

  const structural = results.filter(
    (r) =>
      r.status === 'valid' &&
      (r.direction === 1 || r.direction === -1) &&
      !blockedDirections.has(r.direction),
  );

  if (!structural.length) {
    const blockText = blocks.map((b) => b.text).join(' · ');
    if (pattern.dirty) {
      return {
        ...base,
        motivoFiltro: 'mercado lateral sujo — sem sequência ou zona clara',
        waitReason: `${WAIT_TITLE} Mercado lateral sujo — sem sequência ou zona clara para operar.${
          blockText ? ` ${blockText}.` : ''
        }`,
      };
    }
    const closest = results
      .filter((r) => r.score >= 70)
      .sort((a, b) => b.score - a.score)[0];
    const weak = closest
      ? ` Leitura mais próxima: ${closest.label} (${closest.score}%)${
          closest.quality?.failed?.length
            ? ` — critérios próprios pendentes: ${closest.quality.failed.slice(0, 3).join(' · ')}`
            : ''
        }.`
      : '';
    return {
      ...base,
      motivoFiltro: 'nenhuma estratégia fechou estrutura válida',
      waitReason: `${WAIT_TITLE} Nenhuma das estratégias fechou estrutura válida.${weak}${
        blockText ? ` ${blockText}.` : ''
      }`,
    };
  }

  const up = structural.filter((r) => r.direction === 1);
  const down = structural.filter((r) => r.direction === -1);
  if (up.length && down.length) {
    return {
      ...base,
      motivoFiltro: 'conflito entre estratégias (compra × venda)',
      waitReason: `${WAIT_TITLE} Conflito entre estratégias (compra × venda) — sinal descartado.`,
    };
  }

  // Banco comparativo: TODAS as estratégias (iniciais e objetivas) são
  // simuladas nas últimas velas fechadas do timeframe real, com o mesmo
  // payout, a mesma janela e os mesmos filtros. Antigas e novas disputam em
  // igualdade — nenhuma entra no consenso sem passar por aqui.
  const bank = backtestStrategies(candles, timeframeSeconds, {
    payout: options.payout,
    window: options.simWindow,
  });

  const { pool, conflicts } = dedupeByFamily(structural);
  if (!pool.length) {
    return {
      ...base,
      bank,
      motivoFiltro: `conflito dentro da mesma família: ${conflicts.join(', ')}`,
      waitReason: `${WAIT_TITLE} Estratégias da mesma família apontam direções opostas — sinal descartado.`,
    };
  }

  // Seleção final: encaixe ao vivo (fechamento da vela) + resultado do banco
  // comparativo. Sem amostra própria, a família conceitual responde.
  // Peso do banco comparativo: sem velas fechadas suficientes (print curto),
  // a amostra histórica é ruído e não decide a estratégia — o encaixe ao
  // vivo (fechamento da vela) responde sozinho.
  const bankWeight = candles.length >= MIN_BANK_CANDLES ? 0.4 : 0;
  const ranked = pool
    .map((item) => {
      const bankEntry = bankEntryFor(item, bank);
      const combined =
        bankWeight > 0 && bankEntry && Number.isFinite(bankEntry.score)
          ? Math.round(item.score * (1 - bankWeight) + bankEntry.score * bankWeight)
          : item.score;
      return { ...item, bankEntry, combined };
    })
    .sort((a, b) => b.combined - a.combined || b.score - a.score);
  const winner = ranked[0];
  // Ranking comparativo: além das famílias com leitura válida, entram as
  // leituras em aproximação (near) de outras famílias, como contexto do
  // card. Elas não disputam a escolha — só mostram a comparação.
  const rankedKeys = new Set(ranked.map((item) => item.key));
  const contextReads = results
    .filter((r) => r.direction && r.score >= 50 && !rankedKeys.has(r.key))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, 3 - ranked.length))
    .map((r) => ({
      ...r,
      family: STRATEGY_FAMILY[r.key] || r.key,
      bankEntry: null,
      context: true,
    }));
  const comparison = [...ranked, ...contextReads];
  const tfSeconds = Math.max(1, Math.round(Number(timeframeSeconds) || 60));
  // Leitura do conjunto de velas já com a direção candidata e a amostra
  // histórica da estratégia vencedora.
  const candleSet = analyzeCandleSet(candles, ctx, {
    tradeDir: winner.direction,
    strategyKey: winner.key,
    bankEntry: winner.bankEntry,
    // A vencedora já cumpriu os critérios próprios (qualityOf) e o
    // barrierSpace veio no pacote: leituras limítrofes do conjunto viram
    // diagnóstico, sem travar o mesmo cenário duas vezes.
    strategyValidated: Boolean(winner.quality?.ok),
  });
  // Estrutura consolidada comanda a aprovação: independente da estratégia que
  // disparou, o conjunto precisa estar limpo e com score no piso. Sem isso,
  // o sinal fica em espera/observação, nunca é liberado.
  // O piso de confluência (84) já é cobrado dentro do próprio candleSet —
  // repeti-lo aqui cortaria o mesmo sinal duas vezes.
  if (candleSet.blocked) {
    return {
      ...base,
      bank,
      ranking: ranked,
      priceAction,
      candleSet,
      motivoFiltro: 'estrutura do conjunto não consolidada',
      waitReason: `AGUARDAR — Estrutura do conjunto não consolidada: ${
        candleSet.blockReasons?.[0] || 'leitura estrutural frágil/dividida'
      }.`,
    };
  }
  // A expiração indicada sai do banco quando ele tem amostra: a janela que
  // mais acertou naquele desenho de velas, não uma regra fixa. O conjunto de
  // velas atua como suporte: encurta reação/absorção e estende força alinhada
  // quando o score de confluência está liberado.
  const baseHint = winner.bankEntry
    ? {
        seconds: winner.bankEntry.candles * tfSeconds,
        candles: winner.bankEntry.candles,
        basis: `${winner.bankEntry.samples} sinais simulados venceram em ${
          winner.bankEntry.candles
        } ${winner.bankEntry.candles === 1 ? 'vela' : 'velas'} (margem média ${
          winner.bankEntry.avgMargin
        } ATR)`,
      }
    : computeExpiration(winner, timeframeSeconds);
  let hintCandles = baseHint.candles;
  let hintBasis = baseHint.basis;
  if (candleSet.score >= MIN_CONFLUENCE_SCORE && !candleSet.blocked) {
    if (!winner.bankEntry) {
      hintCandles = candleSet.expirationCandles;
      hintBasis = `${hintBasis} · conjunto sugere ${candleSet.expirationCandles} vela(s) (${candleSet.expirationBasis})`;
    } else if (
      candleSet.expirationCandles < hintCandles &&
      candleSet.trigger?.role === 'absorcao'
    ) {
      hintCandles = candleSet.expirationCandles;
      hintBasis = `${hintBasis} · conjunto encurta para ${hintCandles} vela(s) por absorção/rejeição`;
    } else if (
      candleSet.expirationCandles > hintCandles &&
      candleSet.trigger?.role === 'forca' &&
      candleSet.proportion?.efficiency >= 0.5
    ) {
      hintCandles = candleSet.expirationCandles;
      hintBasis = `${hintBasis} · conjunto estende para ${hintCandles} vela(s) por força alinhada`;
    }
  }
  hintCandles = Math.min(3, Math.max(1, Math.round(hintCandles)));
  const hint = {
    ...baseHint,
    candles: hintCandles,
    seconds: hintCandles * tfSeconds,
    basis: hintBasis,
  };
  // Tempo exato da operação: entrada na abertura de uma vela e expiração no
  // fechamento da vela alvo, com margem segura até esse fechamento.
  const timing = planOperation({
    now: Number.isFinite(options.now) ? Number(options.now) : Date.now(),
    timeframeSeconds: tfSeconds,
    candles: hint.candles,
    strategyKey: winner.key,
    entryAt: Number.isFinite(options.entryAt) ? Number(options.entryAt) : null,
  });
  // O ponto exato de entrada é definido pela estratégia vencedora e pela
  // leitura vela a vela. A simulação testa exatamente esse ponto — não escolhe
  // outro modo/zonas para maquiar a probabilidade.
  const entryPlan = entryPlanForStrategy(winner.key, winner.direction, ctx, priceAction);
  // A simulação testa EXATAMENTE a janela que o plano de tempo vai operar:
  // se o timing alongar a expiração (+1 vela por margem curta), a simulação
  // já é feita na janela final. Nenhum sinal é aprovado em um tempo que a
  // simulação não mediu.
  let simulation = simulatePattern(candles, winner, timeframeSeconds, {
    ctx,
    pattern,
    hint,
    runs: 500,
    entryPlan,
    strategyKey: winner.key,
    windowCandles: timing.candles,
  });
  const windowCovered = (sim) =>
    !sim.ok ||
    (Array.isArray(sim.windows) && sim.windows.some((window) => window.candles === timing.candles));
  if (!windowCovered(simulation)) {
    // Re-simulação única com a janela final (signalBudget segue 1 por print).
    simulation = simulatePattern(candles, winner, timeframeSeconds, {
      ctx,
      pattern,
      hint: { ...hint, candles: timing.candles, seconds: timing.candles * tfSeconds },
      runs: 500,
      entryPlan,
      strategyKey: winner.key,
      windowCandles: timing.candles,
    });
  }
  const simulatedWindow = simulation.ok
    ? (simulation.windows || []).find((window) => window.candles === timing.candles) || null
    : null;

  if (simulation.ok && (!simulatedWindow || !simulatedWindow.tested)) {
    return {
      ...base,
      bank,
      ranking: ranked,
      candleSet,
      simulation,
      motivoFiltro: 'janela negociada não testada pela simulação',
      waitReason: `${WAIT_TITLE} A simulação não cobriu a janela de ${timing.candles} ${
        timing.candles === 1 ? 'vela' : 'velas'
      } que o plano de tempo vai operar — sinal segurado.`,
    };
  }

  if (!simulation.ok || simulation.probability < MIN_PROBABILITY) {
    const detail = simulation.ok
      ? `Probabilidade simulada de ${simulation.probability}% em ${simulation.sample} entradas — abaixo do mínimo de ${MIN_PROBABILITY}%.`
      : simulation.reason;
    return {
      ...base,
      bank,
      ranking: ranked,
      candleSet,
      motivoFiltro: simulation.ok
        ? `probabilidade simulada ${simulation.probability}% abaixo do gate de ${MIN_PROBABILITY}%`
        : simulation.reason,
      waitReason:
        `${WAIT_TITLE} ${detail}` +
        (simulation.entryMode === 'zone'
          ? ` Melhor reação: toque na zona, sem taxa suficiente.`
          : ''),
    };
  }

  // Consenso com peso: direção E ponto exato de entrada precisam ser os mesmos
  // para price action, tendência, estratégias, leituras complementares, visão
  // geral da IA, simulação, plano de entrada e filtro profissional — mas cada
  // pilar pesa conforme a relevância real dele NAQUELE cenário.
  const setupKey = SETUP_BY_STRATEGY[winner.key] || 'continuity';
  const setup = priceAction.setups?.[setupKey];
  const strongReads = results.filter(
    (r) => r.direction && r.score >= 78 && (r.status === 'valid' || r.status === 'near'),
  );
  const opposedStrong = strongReads.filter((r) => r.direction === -winner.direction);
  const entryAligned =
    simulation.entryMode === entryPlan.mode &&
    (entryPlan.mode !== 'zone' ||
      (Number.isFinite(simulation.entryZone) &&
        Math.abs(simulation.entryZone - entryPlan.zone) <= ctx.avgRange * 0.08));
  const expirationAligned =
    Boolean(simulation.expiration) &&
    simulation.expiration.seconds >= timeframeSeconds &&
    simulation.expiration.candles === timing.candles;
  // GATES já cumpridos: a simulação passou o piso e o ponto de entrada é o
  // mesmo plano que a simulação testou. Eles NÃO entram como pilares de
  // consenso — um pilar que nunca pode falhar não é evidência. Ficam
  // registrados à parte e o denominador recebe o crédito fixo equivalente
  // (2 pesos na v39), preservando o mesmo nível de exigência de 0,74 / 0,79.
  const gates = [
    {
      key: 'simulation',
      label: `simulação ≥ ${MIN_PROBABILITY}%`,
      ok: true,
      gate: true,
      detail: `${simulation.probability}% em ${simulation.sample} entradas`,
    },
    {
      key: 'entry',
      label: 'ponto exato de entrada',
      ok: entryAligned && expirationAligned,
      gate: true,
      detail: entryAligned
        ? `entrada ${simulation.entryMode === 'zone' ? 'na zona' : 'a mercado'} · ${timing.candles} ${
            timing.candles === 1 ? 'vela' : 'velas'
          } simuladas e operadas`
        : `entrada simulada (${simulation.entryMode}) diverge do plano (${entryPlan.mode})`,
    },
  ];
  if (!entryAligned || !expirationAligned) {
    return {
      ...base,
      bank,
      ranking: ranked,
      candleSet,
      simulation,
      entryPlan,
      motivoFiltro: 'ponto de entrada/expiração não reconciliados com a simulação',
      waitReason: `${WAIT_TITLE} ${gates[1].detail} — sinal segurado para não operar um tempo/entrada não testados.`,
    };
  }
  const GATE_CREDIT = gates.length;
  const traderFilter = professionalTraderApproval({
    ctx,
    priceAction,
    pattern,
    tradeDir: winner.direction,
    strategyKey: winner.key,
    strategyTags: winner.tags || [],
    timeframeSeconds,
    candleSet,
    expirationCandles: hint.candles,
  });

  const round2 = (value) => Math.round(value * 100) / 100;
  const freeSpaceAtr =
    winner.direction === 1 ? ctx.distanceToResistance : ctx.distanceToSupport;
  const barrier = winner.direction === 1 ? 'resistência' : 'suporte';
  // Armadilhas de virada na MESMA direção do sinal são as que importam; as de
  // sentido oposto ficam nomeadas como tal para o card não parecer contraditório.
  const alignedTraps = blocks
    .filter((b) => b.direction === winner.direction)
    .map((b) => b.text);
  const oppositeTraps = blocks
    .filter((b) => b.direction !== winner.direction)
    .map((b) => b.text);
  const discardedTrap = alignedTraps.length
    ? alignedTraps.join(' · ')
    : `nenhuma armadilha de virada detectada no sentido do sinal${
        oppositeTraps.length ? ` (virada oposta barrada: ${oppositeTraps.join(' · ')})` : ''
      }`;
  const bankSustentation =
    winner.bankEntry && Number.isFinite(winner.bankEntry.sustentation)
      ? winner.bankEntry.sustentation
      : winner.bankEntry && Number.isFinite(winner.bankEntry.sustentacao)
        ? winner.bankEntry.sustentacao
        : null;
  const sustentationEvidence = winner.bankEntry
    ? `margem média ${winner.bankEntry.avgMargin} ATR, excursão adversa ${winner.bankEntry.adverse} ATR${
        bankSustentation != null ? `, sustentação ${Math.round(bankSustentation * 100)}%` : ''
      }`
    : 'sem amostra própria suficiente';
  // Espaço negativo não é "espaço livre até a barreira": é barreira já
  // rompida. O texto muda para não soar contraditório no card.
  const spacePhrase =
    freeSpaceAtr < 0
      ? `barreira rompida: preço ${Math.abs(
          round2(freeSpaceAtr)
        )} ATR além da ${barrier}, sem barreira validada à frente`
      : `espaço livre de ${round2(Number.isFinite(freeSpaceAtr) ? freeSpaceAtr : 0)} ATR até a ${barrier}`;
  const premeditation = {
    armadilhaDescartada: discardedTrap,
    espacoLivreATR: round2(Number.isFinite(freeSpaceAtr) ? freeSpaceAtr : 0),
    espacoTexto: spacePhrase,
    barreira: barrier,
    espacoMinimoATR: traderFilter.premeditation?.espacoMinimoAtr ?? null,
    bloqueioBarreira: traderFilter.premeditation?.bloqueioBarreira || null,
    rompimentoBarreira: Boolean(traderFilter.premeditation?.rompimentoConfirmado),
    barreiraValidada: Boolean(traderFilter.premeditation?.barreiraValidada),
    sustentacaoAteFechamento: sustentationEvidence,
    confirmacaoCandles: `leitura vela a vela ${
      priceAction.direction === winner.direction ? 'alinhada' : 'neutra'
    } · ${scenarioText(ctx)}`,
    confirmacaoSimulacao: `${simulation.probability}% em ${simulation.sample} entradas (holdout, tese ${simulation.thesisLabel})${
      Number.isFinite(simulation.pNull) ? ` · cenário neutro ${simulation.pNull}%` : ''
    }${simulation.fillRate != null && simulation.fillRate < 1 ? ` · acionamento ${Math.round(simulation.fillRate * 100)}%` : ''}`,
    diagnosticoConjunto: candleSet.diagnosis,
    scoreConfluencia: candleSet.score,
    vereditoConjunto: candleSet.verdict,
    expiracaoSugerida: candleSet.expirationCandles,
    justificativaConjunto: candleSet.justification,
  };

  // A mesma evidência não pode ser cobrada duas vezes: quando a estratégia
  // vencedora já confirmou a retomada/continuidade (ou o engolfo na reversão),
  // a leitura complementar equivalente é conferência, não requisito extra.
  const winnerTags = winner.tags || [];
  const duplicateConfirmation = (DUPLICATE_TAGS[winner.key] || []).some((tag) =>
    winnerTags.includes(tag),
  );

  // Reforço entre estratégias: as leituras de alto nível não liberam sinal
  // sozinhas — precisam que outra estratégia sustente a mesma direção com
  // qualidade. Nas bases o critério reduz o alinhamento, sem travar sozinho.
  // Reforço conta famílias distintas: duas leituras da mesma família não
  // valem como duas confirmações independentes.
  const reinforcements = ranked.filter(
    (r) =>
      r.family !== winner.family && r.direction === winner.direction && r.score >= 68,
  );
  const idleMs = Math.max(0, Number(options.idleMs) || 0);
  const strictIdle = idleMs >= IDLE_STRICT_MS;
  // Comando da estratégia: a vencedora cumpriu TODOS os critérios próprios e
  // passou o barrierSpace. Esse lastro dá a ela o protagonismo da aprovação;
  // reforço extra do modo ocioso só continua exigido quando a própria leitura
  // da estratégia não é forte por si.
  const strategyCommand = Boolean(winner.quality?.ok);
  const strategyStrong = strategyCommand && (winner.quality?.score ?? 0) >= 88;
  // Clareza derivada consistente (padrão legível + leitura vela a vela clara +
  // estratégia cumprindo os seus próprios critérios): nesse cenário a confiança
  // geral do print vota no pilar, mas não bloqueia o mesmo sinal de novo.
  const consistencyVision =
    strategyCommand && pattern.clarity >= 26 && priceAction.clarity >= 22;
  // Com leitura estrutural consistente o modo ocioso cobra um reforço apenas;
  // os dois continuam exigidos quando a própria leitura é só mediana.
  // Com a estratégia vencedora cumprindo os próprios critérios, o reforço
  // extra não é exigido: a leitura já tem lastro próprio. Modo ocioso e
  // leitura fraca continuam cobrando reforço.
  const requiredReinforcements = !strictIdle
    ? strategyCommand
      ? 0
      : 1
    : !strategyStrong && !consistencyVision
      ? 2
      : 1;
  const requiredAgreement = strictIdle ? IDLE_MIN_AGREEMENT : MIN_AGREEMENT;

  // Estratégias de reação operam contra a leitura vela a vela por
  // definição: nesse cenário o pilar vota com peso reduzido, sem bloquear.
  const reactionKeys = [
    'reversal',
    'rsiExtreme',
    'bollinger',
    'pinbar',
    'structural',
    'engulf',
    'impulseEngulf',
  ];
  const pillars = [
    {
      key: 'priceAction',
      label: 'leitura vela a vela',
      ok: priceAction.direction === winner.direction,
      // Leitura neutra não é conflito: perde relevância em vez de bloquear.
      weight:
        priceAction.direction === 0
          ? 0.4
          : reactionKeys.includes(winner.key)
            ? 0.25
            : winner.key === 'pullback' || winner.key === 'emaPullback'
              ? 0.4
              : 1,
    },
    {
      key: 'trend',
      label: 'tendência/inclinação',
      ok: trendAgrees(ctx, winner.key, winner.direction),
      // Reversão e exaustão operam contra a inclinação por definição; o
      // engolfo pode ser retomada ou reação na zona.
      weight:
        winner.key === 'reversal' || winner.key === 'rsiExtreme' || winner.key === 'bollinger'
          ? 0.15
          : winner.key === 'structural'
            ? 0.2
            : winner.key === 'pinbar'
              ? 0.25
              : winner.key === 'engulf' || winner.key === 'impulseEngulf'
                ? 0.35
                : 1,
    },
    {
      key: 'regime',
      label: `regime de mercado (${regime.label})`,
      ok: (STRATEGY_REGIMES[winner.key] || []).includes(regime.key),
      // Regime fora do encaixe reduz o alinhamento, sem virar bloqueio
      // absoluto: o cenário travado já foi barrado antes da seleção.
      weight: (STRATEGY_REGIMES[winner.key] || []).includes(regime.key) ? 1 : 0.45,
    },
    {
      key: 'reinforcement',
      label: 'reforço entre estratégias',
      ok: reinforcements.length >= requiredReinforcements,
      // Nenhuma leitura libera sinal sozinha: a vencedora precisa que outra
      // estratégia sustente a mesma direção. Antigas e novas se confirmam.
      weight: 1,
    },
    {
      key: 'strategies',
      label: 'estratégias-base',
      ok: opposedStrong.length === 0,
      // Reversão e exaustão são, por definição, contra o fluxo que acabou de
      // correr; nesse cenário a leitura oposta é o contexto, não o conflito.
      weight:
        winner.key === 'reversal' || winner.key === 'structural'
          ? 0.3
          : winner.key === 'engulf'
            ? 0.45
            : 1,
    },
    {
      key: 'complementary',
      label: `leitura complementar (${setupKey})`,
      ok: Boolean(setup?.active && setup.direction === winner.direction),
      // A leitura complementar é conferência lateral: com a estratégia forte
      // e a clareza consistente, ela registra sem segurar o sinal.
      weight:
        duplicateConfirmation || consistencyVision || strategyStrong || strategyCommand
          ? 0.45
          : 1,
    },
    {
      key: 'vision',
      label: 'visão geral da IA',
      ok: vision.ok,
      // Visão de print real pesa; a visão derivada da simulação repete a
      // clareza do padrão e não deve bloquear o mesmo cenário duas vezes.
      // Com leitura estrutural e clareza derivada consistentes, o pilar vota
      // sem atingir o peso de bloqueio (PILLAR_BLOCK_WEIGHT = 0,5).
      weight: visionSource ? (consistencyVision ? 0.45 : 1) : 0.4,
    },
    {
      key: 'trader',
      label: 'filtro profissional',
      ok: traderFilter.approved,
      weight: 1,
    },
  ];

  const blocking = pillars.filter((p) => !p.ok && p.weight >= PILLAR_BLOCK_WEIGHT);
  const exempted = pillars.filter((p) => !p.ok && p.weight < PILLAR_BLOCK_WEIGHT);
  // gates.length de crédito: exatamente o peso que os dois gates tinham como
  // pilares sempre ok na v39.
  const totalWeight = pillars.reduce((sum, p) => sum + p.weight, 0) + GATE_CREDIT;
  const agreedWeight =
    pillars.reduce((sum, p) => sum + (p.ok ? p.weight : 0), 0) + GATE_CREDIT;
  const agreement = totalWeight ? agreedWeight / totalWeight : 0;
  const consensusOk = blocking.length === 0 && agreement >= requiredAgreement;
  const consensusDetail = pillars.map((p) => ({
    ...p,
    blocking: !p.ok && p.weight >= PILLAR_BLOCK_WEIGHT,
  }));
  const consensus = Object.fromEntries(
    [...pillars, ...gates].map((p) => [p.key, p.ok || p.weight < PILLAR_BLOCK_WEIGHT]),
  );

  if (!consensusOk) {
    const failed = blocking.map((p) => p.label);
    const detail = failed.length
      ? `Pilares relevantes divergentes: ${failed.join(' · ')}.`
      : `Alinhamento ponderado de ${Math.round(agreement * 100)}% abaixo do mínimo de ${Math.round(
          requiredAgreement * 100,
        )}%.`;
    const traderNote =
      traderFilter && !traderFilter.approved && traderFilter.reasons?.length
        ? ` Filtro profissional: ${traderFilter.reasons.join(' · ')}.`
        : '';
    const note = exempted.length
      ? ` Fora de contexto neste cenário (não bloqueiam): ${exempted
          .map((p) => p.label)
          .join(' · ')}.`
      : '';
    const reinforceNote =
      reinforcements.length < requiredReinforcements
        ? ` A leitura vencedora (${winner.label}) precisa de ${requiredReinforcements} reforço(s) na mesma direção e tem ${reinforcements.length}.`
        : '';
    const idleNote = strictIdle
      ? ` Análise após intervalo longo entre operações: exigência elevada para alinhamento ≥ ${Math.round(
          requiredAgreement * 100,
        )}% e ${requiredReinforcements} reforços.`
      : '';
    return {
      ...base,
      simulation,
      bank,
      ranking: ranked,
      priceAction,
      candleSet,
      entryPlan,
      traderFilter,
      motivoFiltro: 'consenso ponderado divergente entre os pilares relevantes',
      pillars: consensusDetail,
      consensus,
      agreement,
      waitReason: `AGUARDAR - Sem consenso técnico dos critérios relevantes para operação profissional. ${detail}${traderNote}${note}${reinforceNote}${idleNote}`,
    };
  }

  return {
    ...base,
    simulation,
    bank,
    ranking: ranked,
    candleSet,
    signal: {
      strategyKey: winner.key,
      strategyLabel: winner.label,
      reason: winner.reason,
      tags: winner.tags || [],
      direction: winner.direction,
      probability: simulation.probability,
      // Tempo da operação: aprendido no banco/ação, alinhado ao fechamento
      // exato da vela alvo no relógio do timeframe ativo.
      expiration: {
        seconds: timing.seconds,
        candles: timing.candles,
        openAt: timing.openAt,
        closeAt: timing.closeAt,
        entryAt: timing.entryAt,
        marginSeconds: timing.marginSeconds,
        marginFrac: timing.marginFrac,
        extended: timing.extended,
        basis: timing.basis,
        label:
          timing.seconds < 60
            ? `${timing.seconds}s`
            : `${Math.round(timing.seconds / 60)}min`,
        simCandles: simulation.expiration ? simulation.expiration.candles : null,
      },
      acaoTecnica: timing.action,
      comportamento: timing.behavior,
      tempoOperacao: {
        velas: timing.candles,
        segundos: timing.seconds,
        entradaEm: timing.entryAt,
        aberturaVela: timing.openAt,
        fechamentoVela: timing.closeAt,
        fechamentoLabel: closeLabel(timing.closeAt),
        margemSegundos: timing.marginSeconds,
        margemVela: timing.marginFrac,
        velaAtual: {
          decorrido: timing.clock.elapsedMs,
          restante: timing.clock.remainingMs,
          decorridoFrac: timing.clock.elapsedFrac,
        },
        comportamento: BEHAVIOR_LABEL[timing.behavior] || timing.behavior,
        base: timing.basis,
      },
      justificativaTrader: `${operationTimingText({
        winner,
        timing,
        bankEntry: winner.bankEntry,
        regime,
      })} Premeditação: armadilha descartada — ${discardedTrap}; ${spacePhrase}; fechamentos anteriores e simulação (${simulation.probability}% em ${
        simulation.sample
      } entradas) confirmam sustentação até o fechamento da vela alvo.`,
      premeditacao: premeditation,
      premeditation: premeditation,
      armadilhaDescartada: discardedTrap,
      espacoLivreATR: round2(Number.isFinite(freeSpaceAtr) ? freeSpaceAtr : 0),
      espacoTexto: spacePhrase,
      bloqueioBarreira: traderFilter.premeditation?.bloqueioBarreira || null,
      rompimentoBarreira: Boolean(traderFilter.premeditation?.rompimentoConfirmado),
      candleSet,
      // Critérios próprios da estratégia vencedora: o card mostra o que foi
      // cobrado dela, sem contradizer a leitura que liberou o sinal.
      qualidadeEstrategia: winner.quality || null,
      conjuntoVelas: candleSet,
      diagnosticoConjunto: candleSet.diagnosis,
      leituraProporcao: candleSet.proportionLabel,
      vereditoConjunto: candleSet.verdict,
      scoreConfluencia: candleSet.score,
      expiracaoSugerida: candleSet.expirationCandles,
      justificativaConjunto: candleSet.justification,
      entryMode: simulation.entryMode,
      entryZone: simulation.entryZone,
      simulation: {
        runs: simulation.runs,
        sample: simulation.sample,
        wins: simulation.wins,
        trainRate: simulation.trainRate,
        sampleTrain: simulation.sampleTrain,
        seed: simulation.seed,
        thesis: simulation.thesis,
        thesisLabel: simulation.thesisLabel,
        probability: simulation.probability,
        rawProbability: simulation.rawProbability,
        pNull: simulation.pNull,
        pNullRaw: simulation.pNullRaw,
        pNullSample: simulation.pNullSample,
        fillRate: simulation.fillRate,
        entryMode: simulation.entryMode,
        simCandles: simulation.expiration ? simulation.expiration.candles : null,
        windows: simulation.windows || [],
        maeLimitAtr: simulation.maeLimitAtr,
      },
      pattern,
      blocks,
      scenario: scenarioText(ctx),
      slope: ctx.slopeNorm,
      entryPlan,
      consensus,
      consensusDetail,
      gates,
      agreement: Math.round(agreement * 100) / 100,
      reinforcements: reinforcements.length,
      strictIdle,
      requiredReinforcements,
      requiredAgreement,
      traderFilter,
      vision,
      pair: options.pair || null,
      timeframeSeconds,
      regime: { key: regime.key, label: regime.label, reason: regime.reason },
      family: winner.family,
      refinedBy: winner.siblings,
      taxaAcertoSimulada: simulation.probability,
      // Telemetria da simulação: cenário neutro (pNull) e taxa de
      // acionamento no modo zona ficam no sinal para auditoria real.
      pNull: simulation.pNull,
      pNullSample: simulation.pNullSample,
      fillRate: simulation.fillRate,
      janelaSimulada: simulatedWindow,
      simulationWindows: simulation.windows || [],
      resultadoLiquidoSimulado: winner.bankEntry ? winner.bankEntry.net : null,
      motivoFiltro: `oportunidade limpa: regime ${regime.label}, banco ${
        winner.bankEntry
          ? `${winner.bankEntry.samples} amostras a ${Math.round(winner.bankEntry.rate * 100)}%`
          : 'sem amostra própria (família respondeu)'
      } e consenso de ${Math.round(agreement * 100)}%`,
      filtroSeguranca: {
        status: 'liberado',
        gate: MIN_PROBABILITY,
        regime: regime.key,
        regimeOk: (STRATEGY_REGIMES[winner.key] || []).includes(regime.key),
        agreement: Math.round(agreement * 100) / 100,
        requiredAgreement,
        reinforcements: reinforcements.length,
        requiredReinforcements,
        traderApproved: traderFilter.approved,
        barreiraOk: !traderFilter.premeditation?.bloqueioBarreira,
        objective: OBJECTIVE_KEYS.includes(winner.key),
        scoreConfluencia: candleSet.score,
        pisoConfluencia: MIN_CONFLUENCE_SCORE,
        conjuntoOk: !candleSet.blocked,
        diagnosticoConjunto: candleSet.diagnosis,
      },
      bank: {
        window: bank.window,
        payout: bank.payout,
        timeAnchor: bank.timeAnchor,
        // Peso do banco na seleção: 0 quando o print não tem velas fechadas
        // suficientes para uma amostra confiável.
        weight: bankWeight,
        samples: winner.bankEntry ? winner.bankEntry.samples : 0,
        rate: winner.bankEntry ? winner.bankEntry.rate : null,
        recentRate: winner.bankEntry ? winner.bankEntry.recentRate : null,
        net: winner.bankEntry ? winner.bankEntry.net : null,
        maxDrawdown: winner.bankEntry ? winner.bankEntry.maxDrawdown : null,
        candles: winner.bankEntry ? winner.bankEntry.candles : null,
        avgMargin: winner.bankEntry ? winner.bankEntry.avgMargin : null,
        adverse: winner.bankEntry ? winner.bankEntry.adverse : null,
      },
      ranking: comparison.map((item, index) => ({
        rank: index + 1,
        key: item.key,
        label: item.label,
        family: item.family,
        direction: item.direction,
        liveScore: item.score,
        bankScore: item.bankEntry ? item.bankEntry.score : null,
        samples: item.bankEntry ? item.bankEntry.samples : 0,
        rate: item.bankEntry ? item.bankEntry.rate : null,
        recentRate: item.bankEntry ? item.bankEntry.recentRate : null,
        net: item.bankEntry ? item.bankEntry.net : null,
        maxDrawdown: item.bankEntry ? item.bankEntry.maxDrawdown : null,
        avgMargin: item.bankEntry ? item.bankEntry.avgMargin : null,
        candles: item.bankEntry ? item.bankEntry.candles : null,
        selected: item.key === winner.key,
      })),
    },
  };
}
