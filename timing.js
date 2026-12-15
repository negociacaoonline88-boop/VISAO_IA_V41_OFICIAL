// Tempo individualizado por operação.
// Cada sinal carrega a AÇÃO TÉCNICA que o gerou e o tempo exato que essa ação
// custa para se desenvolver: entrada no início de uma vela do timeframe real e
// saída no FECHAMENTO exato da vela alvo (1, 2 ou 3 velas depois). Nada de
// janela genérica: o relógio do gráfico é a única referência.

// Antecedência mínima para o trader trocar de app e enviar a ordem. A entrada
// continua caindo na abertura exata de uma vela — a antecedência nunca
// desalinha o relógio do gráfico.
export const MIN_ENTRY_LEAD_MS = 30000;
// Margem mínima da vela de entrada para a ação ter fôlego até o fechamento.
// Abaixo disso (toque de zona no fim da vela), a operação ganha +1 vela em vez
// de ser cortada no meio do caminho.
export const MIN_CANDLE_MARGIN = 0.35;

export const STRATEGY_ACTION = {
  pullback: 'correção/pullback em tendência',
  emaPullback: 'toque na EMA 9 dentro da tendência',
  reversal: 'rejeição em topo/fundo com retorno à média',
  rsiExtreme: 'retorno à média após RSI(14) extremo',
  bollinger: 'rejeição na banda (retorno à média)',
  flow: 'continuação do fluxo de velas',
  microBreak: 'rompimento de micro-estrutura',
  institutional: 'rejeição na zona institucional',
  structural: 'rejeição rápida de exaustão',
  pinbar: 'pavio de exaustão (rejeição imediata)',
  engulf: 'engolfo de confirmação',
  impulseEngulf: 'engolfo de impulso',
};

// reaction  → resposta imediata: mira o fechamento da vela de reação (1 vela).
// continuation → deslocamento: precisa do tempo de maturação aprendido no
// banco (1, 2 ou 3 velas completas) para o preço percorrer o trajeto.
export const STRATEGY_BEHAVIOR = {
  pullback: 'continuation',
  emaPullback: 'continuation',
  reversal: 'reaction',
  rsiExtreme: 'reaction',
  bollinger: 'reaction',
  flow: 'continuation',
  microBreak: 'continuation',
  institutional: 'reaction',
  structural: 'reaction',
  pinbar: 'reaction',
  engulf: 'continuation',
  impulseEngulf: 'continuation',
};

export const BEHAVIOR_LABEL = {
  reaction: 'resposta imediata',
  continuation: 'deslocamento/continuação',
};

const round2 = (value) => Math.round(value * 100) / 100;

export function timeframeMsOf(timeframeSeconds) {
  return Math.max(1, Math.round(Number(timeframeSeconds) || 60)) * 1000;
}

/** Início (abertura) da vela que contém `ms` no timeframe ativo. */
export function candleStartOf(ms, timeframeSeconds) {
  const tfMs = timeframeMsOf(timeframeSeconds);
  return Math.floor(ms / tfMs) * tfMs;
}

/** Relógio da vela atual: tempo decorrido e tempo restante até o fechamento. */
export function candleClock(now, timeframeSeconds) {
  const tfMs = timeframeMsOf(timeframeSeconds);
  const start = candleStartOf(now, timeframeSeconds);
  const end = start + tfMs;
  return {
    start,
    end,
    elapsedMs: now - start,
    remainingMs: Math.max(0, end - now),
    elapsedFrac: round2((now - start) / tfMs),
    remainingFrac: round2(Math.max(0, end - now) / tfMs),
  };
}

/** Abertura da próxima vela que ainda dá a antecedência mínima de preparo. */
export function nextCandleOpen(now, timeframeSeconds, minLeadMs = MIN_ENTRY_LEAD_MS) {
  const tfMs = timeframeMsOf(timeframeSeconds);
  return Math.ceil((now + Math.max(0, minLeadMs)) / tfMs) * tfMs;
}

/**
 * Plano de tempo de UMA operação.
 *
 * `candles` é o tempo de maturação da ação (aprendido no banco comparativo ou
 * a regra mínima da ação). A entrada é sempre a abertura exata de uma vela e a
 * expiração é o fechamento exato da vela alvo — portanto
 * `seconds === candles × timeframe` quando a entrada cai na abertura.
 *
 * Quando a entrada real acontece no meio da vela (toque de zona), o relógio é
 * recontado e, se sobrar menos que `MIN_CANDLE_MARGIN` da vela, a operação
 * ganha uma vela inteira de fôlego em vez de expirar cedo demais.
 */
export function planOperation({
  now = Date.now(),
  timeframeSeconds = 60,
  candles = 1,
  strategyKey = '',
  entryAt = null,
} = {}) {
  const tf = Math.max(1, Math.round(Number(timeframeSeconds) || 60));
  const tfMs = timeframeMsOf(tf);
  const behavior = STRATEGY_BEHAVIOR[strategyKey] || 'continuation';
  const action = STRATEGY_ACTION[strategyKey] || 'leitura técnica';
  const plannedEntry = Number.isFinite(entryAt)
    ? Math.round(entryAt)
    : nextCandleOpen(now, tf);
  const entryIndex = Math.floor(plannedEntry / tfMs);
  const openAt = entryIndex * tfMs;

  let target = Math.max(1, Math.round(Number(candles) || 1));
  let closeAt = (entryIndex + target) * tfMs;
  let marginMs = closeAt - plannedEntry;
  let extended = false;
  if (marginMs < tfMs * MIN_CANDLE_MARGIN) {
    target += 1;
    closeAt = (entryIndex + target) * tfMs;
    marginMs = closeAt - plannedEntry;
    extended = true;
  }

  const clock = candleClock(now, tf);
  return {
    entryAt: plannedEntry,
    leadMs: Math.max(0, plannedEntry - now),
    openAt,
    closeAt,
    candles: target,
    seconds: Math.max(1, Math.round(marginMs / 1000)),
    marginSeconds: Math.max(0, Math.round(marginMs / 1000)),
    marginFrac: round2(marginMs / tfMs),
    extended,
    behavior,
    behaviorLabel: BEHAVIOR_LABEL[behavior],
    action,
    timeframeSeconds: tf,
    clock,
    basis: extended
      ? `${action}: ${target} velas — margem curta na vela de entrada, 1 vela extra de fôlego`
      : `${action}: ${target} ${target === 1 ? 'vela' : 'velas'} até o fechamento exato da vela alvo`,
  };
}

/** Horário do fechamento alvo no fuso do dispositivo. */
export function closeLabel(closeAt) {
  if (!Number.isFinite(closeAt)) return '—';
  return new Date(closeAt).toLocaleTimeString('pt-BR', { hour12: false });
}
