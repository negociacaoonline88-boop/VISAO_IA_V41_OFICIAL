import { evaluate } from './core/decision.js';
import { MIN_PROBABILITY } from './core/strategies.js';
import { closeLabel, planOperation } from './core/timing.js';
import { Simulator } from './core/simulator.js';
import { extractChartImage, readChartLabels } from './core/vision.js';
import { PAIRS, SPEEDS, TIMEFRAMES, getPair, getTimeframe } from './data/pairs.js';
import { clearHistory, loadState, saveState } from './state.js';
import {
  isAlarmRunning,
  notify,
  notifyStatus,
  playEntrySound,
  playSignalSound,
  registerServiceWorker,
  requestNotifications,
  startAlarm,
  stopAlarm,
  unlockAudio,
  vibrate,
} from './ui/alerts.js';
import { PriceChart } from './ui/chart.js';
import { clockSpan, dirShort, fmtDuration, fmtPrice, fmtTime } from './ui/format.js';
import {
  refreshSignalStatus,
  renderEntryBanner,
  renderHistory,
  renderReadPanel,
  renderSignalPanel,
  renderStats,
  renderStrategies,
} from './ui/render.js';

const MAX_SERIES = 180;

const state = loadState();
let pair = getPair(state.pairId);
let timeframe = getTimeframe(state.timeframeId);
let sim = null;
let series = [];
let sequence = 0;
let decision = null;
let active = null;
let alarmPending = false;
let alarmDismissed = false;
// Modo 1 sinal por análise: cada print (ou cenário novo) libera um único sinal.
let signalBudget = 0;
let printMissReason = '';
let sourceMode = 'sim';
let lastDecisionKey = '';
let lastStrategyKey = '';
let lastPrint = null;
let previewUrl = null;
let analyzing = false;
let installPrompt = null;
let toastTimer = null;
let chart = null;

const els = {};
const NOTIFY_DEFAULT_NOTE =
  'O navegador só entrega alertas do sistema depois que você autorizar. Com o app aberto em segundo plano o alerta local pode funcionar; com o app fechado é necessário Web Push com servidor (VAPID), que não está incluído nesta versão estática.';

function $(id) {
  return document.getElementById(id);
}

function init() {
  chart = new PriceChart($('chart'));

  Object.assign(els, {
    pairSelect: $('pairSelect'),
    tfChips: $('tfChips'),
    speedChips: $('speedChips'),
    analyzeBtn: $('analyzeBtn'),
    fileInput: $('fileInput'),
    cameraBtn: $('cameraBtn'),
    cameraInput: $('cameraInput'),
    printPreview: $('printPreview'),
    printThumb: $('printThumb'),
    printName: $('printName'),
    printHint: $('printHint'),
    simBtn: $('simBtn'),
    newScenarioBtn: $('newScenarioBtn'),
    sourceLabel: $('sourceLabel'),
    readPanel: $('readPanel'),
    chartPair: $('chartPair'),
    chartTf: $('chartTf'),
    chartState: $('chartState'),
    simState: $('simState'),
    notifyBtn: $('notifyBtn'),
    banner: $('entryBanner'),
    signalPanel: $('signalPanel'),
    strategyList: $('strategyList'),
    stats: $('stats'),
    historyList: $('historyList'),
    clearHistoryBtn: $('clearHistoryBtn'),
    soundToggle: $('soundToggle'),
    alarmToggle: $('alarmToggle'),
    alarmTestBtn: $('alarmTestBtn'),
    alarmOverlay: $('alarmOverlay'),
    alarmDismissBtn: $('alarmDismissBtn'),
    alarmEnterBtn: $('alarmEnterBtn'),
    clockAlarmToggle: $('clockAlarmToggle'),
    clockAlarmTestBtn: $('clockAlarmTestBtn'),
    notifyPermissionBtn: $('notifyPermissionBtn'),
    notifyStatus: $('notifyStatus'),
    notifyNote: $('notifyNote'),
    installBtn: $('installBtn'),
    toast: $('toast'),
  });

  buildPairSelect();
  paintChips(els.tfChips, TIMEFRAMES, timeframe.id);
  paintChips(els.speedChips, SPEEDS, String(state.speed));
  els.soundToggle.checked = Boolean(state.sound);
  if (els.alarmToggle) els.alarmToggle.checked = Boolean(state.alarm);
  if (els.clockAlarmToggle) els.clockAlarmToggle.checked = Boolean(state.clockAlarm);

  bindEvents();
  startFreshSim(true);
  registerServiceWorker();
  updateNotifyUI();
  setInterval(tick, 500);
}

/* ------------------------------------------------------------------ UI base */

function buildPairSelect() {
  const groups = new Map();
  for (const item of PAIRS) {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }
  els.pairSelect.innerHTML = [...groups.entries()]
    .map(
      ([group, list]) =>
        `<optgroup label="${group}">${list
          .map((item) => `<option value="${item.id}">${item.label}</option>`)
          .join('')}</optgroup>`,
    )
    .join('');
  els.pairSelect.value = pair.id;
}

function paintChips(container, items, activeId) {
  container.innerHTML = items
    .map(
      (item) =>
        `<button type="button" class="chip${item.id === activeId ? ' active' : ''}" data-id="${item.id}">${item.label}</button>`,
    )
    .join('');
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3600);
}

/* ------------------------------------------------------------------ cenário */

function startFreshSim(autostart) {
  discardActive();
  if (sim) sim.stop();
  sim = new Simulator({ pair, timeframe, onCandle: handleCandle });
  series = sim.seed(90);
  sequence = series.length;
  sourceMode = 'sim';
  lastPrint = null;
  clearPrintPreview();
  els.sourceLabel.textContent = 'cenário simulado · uma vela por ciclo';
  decision = evaluate(series, timeframe.seconds, {
    source: 'sim',
    pair: pair.label,
    payout: payoutRatio(),
    idleMs: idleGapMs(),
    now: Date.now(),
  });
  lastDecisionKey = '';
  lastStrategyKey = '';
  signalBudget = 1;
  printMissReason = '';
  els.chartPair.textContent = pair.label;
  els.chartTf.textContent = timeframe.label;
  renderAll();
  if (autostart) sim.start(state.speed);
  updateSimState();
  maybeActivate();
}

function handleCandle(_candle, all) {
  sequence += 1;
  series = all.slice(-MAX_SERIES);
  afterCandles();
}

// Intervalo desde a última operação encerrada. Não é pausa nem bloqueio por
// resultado: é só o rigor extra do motor para análises após longo intervalo.
function idleGapMs() {
  const last = state.history?.[0];
  return last?.closedAt ? Date.now() - last.closedAt : 0;
}

// Payout configurado (percentual pago no acerto) usado no resultado líquido
// simulado do banco comparativo.
function payoutRatio() {
  return (Number(state.payout) || 87) / 100;
}

function currentVision() {
  return sourceMode === 'print' && lastPrint
    ? { confidence: lastPrint.confidence, count: lastPrint.count }
    : null;
}

function afterCandles() {
  decision = evaluate(series, timeframe.seconds, {
    source: sourceMode,
    vision: currentVision(),
    pair: pair.label,
    payout: payoutRatio(),
    idleMs: idleGapMs(),
    now: Date.now(),
  });
  chart.draw({ candles: series, decision, active, pair });
  renderDecision();
  renderStrategyPanel();
  updateSimState();
  maybeActivate();
  tick();
}

function renderAll() {
  chart.draw({ candles: series, decision, active, pair });
  renderDecision(true);
  renderStrategyPanel(true);
  renderReadPanel(els.readPanel, { decision, lastPrint, pair, timeframe });
  renderHistory(els.historyList, state.history);
  renderStats(els.stats, state.history);
  tick();
}

function renderDecision(force = false) {
  const sourceLabel = sourceMode === 'print' ? 'print analisado' : 'cenário simulado';
  const wait = decision?.ready ? decision.waitReason : 'sem leitura';
  const printNote =
    !active && signalBudget <= 0
      ? 'AGUARDAR — 1 sinal por análise: envie um novo print ou gere um novo cenário.'
      : !active && printMissReason && !decision?.signal
        ? printMissReason
        : '';
  const key = active
    ? `a:${active.id}:${active.announced}:${active.entryMode}`
    : `w:${wait}:${decision?.signal?.strategyKey || 'none'}:${decision?.candidate?.key || ''}:${
        decision?.candidate?.score || 0
      }:${(decision?.blocks || []).map((b) => b.text).join('|')}:${printNote}`;
  if (!force && key === lastDecisionKey) return;
  lastDecisionKey = key;
  renderSignalPanel(els.signalPanel, {
    decision,
    active,
    pair,
    timeframe,
    sourceLabel,
    printNote,
  });
}

function renderStrategyPanel(force = false) {
  const signature = decision?.ready
    ? decision.results
        .map((r) => `${r.key}:${r.status}:${r.score}:${r.reason}:${r.block?.text || ''}`)
        .join('|')
    : 'none';
  if (!force && signature === lastStrategyKey) return;
  lastStrategyKey = signature;
  renderStrategies(els.strategyList, decision);
}

function updateSimState() {
  const running = Boolean(sim?.running);
  els.simState.textContent = running ? 'simulando' : 'pausado';
  els.simState.classList.toggle('paused', !running);
  els.simBtn.textContent = running ? 'Pausar' : 'Retomar';
  els.simBtn.classList.toggle('running', running);
  const source = sourceMode === 'print' ? 'print + simulação' : 'cenário simulado';
  els.chartState.textContent = running ? `${source} · ${timeframe.label}` : 'simulação pausada';
}

/* ------------------------------------------------------------------ sinal */

function maybeActivate() {
  if (active || !decision?.signal || signalBudget <= 0) return;
  signalBudget -= 1;
  activateSignal(decision.signal);
}

/**
 * Reconciliação janela simulada × janela operada.
 * Se o relógio alongou a operação (+1 vela por margem curta), a janela final
 * precisa ter sido medida pela simulação e passar o mesmo piso. Caso
 * contrário o sinal NÃO é operado — nunca se opera um tempo não testado.
 */
function simulatedWindowFor(signalLike, candles) {
  const windows = signalLike?.simulationWindows || signalLike?.simulation?.windows || [];
  const target = windows.find((window) => Number(window.candles) === Number(candles));
  if (!target) {
    return {
      ok: false,
      reason: `Janela de ${candles} ${candles === 1 ? 'vela' : 'velas'} não foi simulada — sinal cancelado.`,
    };
  }
  if (!target.tested || Number(target.probability) < MIN_PROBABILITY) {
    return {
      ok: false,
      reason: `Janela de ${candles} ${candles === 1 ? 'vela' : 'velas'} ficou em ${
        target.probability ?? 0
      }% na simulação — sinal cancelado em vez de operar um tempo não aprovado.`,
    };
  }
  return { ok: true, window: target };
}

function activateSignal(signal) {
  const now = Date.now();
  // Tempo exato da operação: a ação escolhida já chega com o número de velas
  // que comprovou vencer, a abertura e o fechamento exato da vela alvo.
  const planned = signal.tempoOperacao || null;
  const entry = planOperation({
    now,
    timeframeSeconds: timeframe.seconds,
    candles: signal.expiration?.candles || 1,
    strategyKey: signal.strategyKey,
    entryAt: Number.isFinite(planned?.entradaEm) ? planned.entradaEm : null,
  });
  const targetCandles = Math.max(1, entry.candles);
  const lastCandle = series[series.length - 1];
  const entryMode = signal.entryMode || 'market';
  const entryZone = signal.entryZone ?? null;

  active = {
    id: `${now}-${signal.strategyKey}`,
    pairId: pair.id,
    pairLabel: pair.label,
    digits: pair.digits,
    timeframe: timeframe.label,
    direction: signal.direction,
    strategyKey: signal.strategyKey,
    strategyLabel: signal.strategyLabel,
    regime: signal.regime || null,
    bank: signal.bank || null,
    motivoFiltro: signal.motivoFiltro || '',
    reason: signal.reason,
    tags: signal.tags || [],
    probability: signal.probability,
    scenario: signal.scenario,
    slopeText: `${signal.slope >= 0 ? '+' : ''}${signal.slope.toFixed(2).replace('.', ',')}`,
    expiration: {
      ...signal.expiration,
      seconds: entry.seconds,
      candles: entry.candles,
      openAt: entry.openAt,
      closeAt: entry.closeAt,
      marginSeconds: entry.marginSeconds,
      marginFrac: entry.marginFrac,
      basis: signal.expiration?.basis || entry.basis,
    },
    acaoTecnica: signal.acaoTecnica || entry.action,
    comportamento: entry.behavior,
    justificativaTrader: signal.justificativaTrader || '',
    premeditacao: signal.premeditacao || null,
    premeditation: signal.premeditation || null,
    armadilhaDescartada: signal.armadilhaDescartada || '',
    espacoLivreATR: signal.espacoLivreATR || null,
    candleSet: signal.candleSet || signal.conjuntoVelas || null,
    qualidadeEstrategia: signal.qualidadeEstrategia || null,
    diagnosticoConjunto: signal.diagnosticoConjunto || '',
    leituraProporcao: signal.leituraProporcao || '',
    vereditoConjunto: signal.vereditoConjunto || '',
    scoreConfluencia: signal.scoreConfluencia ?? null,
    expiracaoSugerida: signal.expiracaoSugerida ?? null,
    justificativaConjunto: signal.justificativaConjunto || '',
    entryMode,
    entryZone,
    zoneArmed: entryMode !== 'zone',
    zoneStart: sequence,
    zoneCandles: 3,
    simulation: signal.simulation || null,
    simulationWindows: signal.simulationWindows || signal.simulation?.windows || [],
    pNull: signal.pNull ?? null,
    fillRate: signal.fillRate ?? null,
    blocks: signal.blocks,
    // planOperation devolve `entryAt`; usar outro campo deixava a entrada sem
    // data e o card exibia "Invalid Date" / "NaN:NaN".
    entryAt: entry.entryAt,
    leadMs: entry.leadMs,
    entryBasis: entry.basis,
    entryPrice: entryMode === 'zone' && entryZone ? entryZone : lastCandle?.c ?? pair.base,
    announced: false,
    entered: false,
    candlesAtEntry: null,
    targetCandles,
  };

  lastDecisionKey = '';
  printMissReason = '';
  playSignalSound(state.sound);
  vibrate([50, 40, 50]);
  const entryText =
    active.entryMode === 'zone'
      ? `Zona ${fmtPrice(active.entryZone, pair.digits)} · janela em ${clockSpan(
          active.leadMs,
        )} (${active.entryBasis}).`
      : `Entrada ${fmtTime(active.entryAt)} · em ${clockSpan(active.leadMs)} (${
          active.entryBasis
        }).`;
  const timeText = `${active.targetCandles} ${
    active.targetCandles === 1 ? 'vela' : 'velas'
  } (${fmtDuration(active.expiration.seconds)}) até ${closeLabel(active.expiration.closeAt)}`;
  // Notificação comum antiga: não usar como fallback quando o modo de
  // alarme estilo relógio estiver ativo (ele substitui esta notificação).
  if (!state.clockAlarm) {
    notify(
      `Sinal válido · ${pair.label}`,
      `${dirShort(signal.direction)} · ${signal.probability}% · ${signal.strategyLabel} · ${active.acaoTecnica}. ${entryText} ${timeText}.`,
      { tag: 'visao-signal' },
    );
  }
  // Camada extra estilo alarme de celular: apenas quando o sinal é aprovado
  // para operar (nunca em espera/observação/bloqueado).
  if (state.alarm) {
    notify(
      'SINAL PRONTO — OPERAR AGORA',
      `${pair.label} · ${dirShort(signal.direction)} · ${signal.probability}% · ${signal.strategyLabel}. ${entryText} ${timeText}.`,
      { tag: 'visao-alarm', requireInteraction: true },
    );
    startAlarm({ sound: state.sound, vibrate: true });
    showAlarmOverlay(active);
    alarmPending = true;
    alarmDismissed = false;
  }
  // Novo: alarme estilo relógio na saída do sinal (com ações Dispensar /
  // Entrar no aplicativo), disparado apenas em sinal aprovado.
  if (state.clockAlarm) {
    notify(
      'SINAL PRONTO — OPERAR AGORA',
      `${pair.label} · ${dirShort(signal.direction)} · ${signal.probability}% · ${signal.strategyLabel}. ${entryText} ${timeText}.`,
      {
        tag: 'visao-clock-alarm',
        requireInteraction: true,
        actions: [
          { action: 'dismiss', title: 'Dispensar' },
          { action: 'enter', title: 'Entrar no aplicativo' },
        ],
        data: { url: './', signalId: active.id },
      },
    );
    startAlarm({ sound: state.sound, vibrate: true });
    showAlarmOverlay(active);
    alarmPending = true;
    alarmDismissed = false;
  }
  renderAll();
  toast(
    active.entryMode === 'zone'
      ? `Sinal ${dirShort(active.direction)} · zona ${fmtPrice(
          active.entryZone,
          pair.digits,
        )} · janela em ${clockSpan(active.leadMs)}`
      : `Sinal ${dirShort(active.direction)} · ${signal.strategyLabel} · executa em ${clockSpan(
          active.leadMs,
        )}`,
  );
}

function fireEntry() {
  if (!active || active.announced) return;
  active.announced = true;
  active.entered = true;
  active.candlesAtEntry = sequence;
  if (active.entryMode === 'zone' && active.entryZone) {
    active.entryAt = Date.now();
    active.entryPrice = active.entryZone;
  } else {
    const lastCandle = series[series.length - 1];
    if (lastCandle) active.entryPrice = lastCandle.c;
  }

  // Recontagem no relógio real: o tempo que falta até o fechamento exato da
  // vela alvo é o tempo da operação. Se a entrada caiu no fim de uma vela
  // (toque de zona), a ação ganha +1 vela de fôlego em vez de expirar cedo.
  const timing = planOperation({
    now: active.entryAt,
    timeframeSeconds: timeframe.seconds,
    candles: active.expiration.candles,
    strategyKey: active.strategyKey,
    entryAt: active.entryAt,
  });
  active.expiration = {
    ...active.expiration,
    seconds: timing.seconds,
    candles: timing.candles,
    openAt: timing.openAt,
    closeAt: timing.closeAt,
    marginSeconds: timing.marginSeconds,
    marginFrac: timing.marginFrac,
    extended: timing.extended,
    basis: timing.basis,
  };
  active.targetCandles = timing.candles;
  active.tempoOperacao = {
    ...(active.tempoOperacao || {}),
    velas: timing.candles,
    segundos: timing.seconds,
    entradaEm: timing.entryAt,
    aberturaVela: timing.openAt,
    fechamentoVela: timing.closeAt,
    fechamentoLabel: closeLabel(timing.closeAt),
    margemSegundos: timing.marginSeconds,
    margemVela: timing.marginFrac,
    base: timing.basis,
  };

  // O toque da zona pode cair no fim da vela e alongar a operação em +1
  // vela. A janela final tem de estar aprovada pela simulação; senão o sinal
  // é cancelado em vez de operar um tempo não testado.
  const windowGuard = simulatedWindowFor(active, timing.candles);
  if (!windowGuard.ok) {
    active = null;
    lastDecisionKey = '';
    dismissAlarm();
    renderAll();
    toast(windowGuard.reason);
    return;
  }
  active.simulatedWindow = windowGuard.window;

  playEntrySound(state.sound);
  vibrate([120, 60, 120, 60, 220]);
  notify(
    'ENTRAR AGORA',
    `${active.pairLabel} · ${dirShort(active.direction)} · ${active.strategyLabel} · ${timing.candles} ${
      timing.candles === 1 ? 'vela' : 'velas'
    } (${fmtDuration(timing.seconds)}) até ${closeLabel(timing.closeAt)}.`,
    { tag: 'visao-entry', requireInteraction: true },
  );
  document.body.classList.add('flash-entry');
  setTimeout(() => document.body.classList.remove('flash-entry'), 1600);
  lastDecisionKey = '';
  renderDecision(true);
}

function resolveActive() {
  if (!active) return;
  const exitPrice = series[series.length - 1]?.c ?? active.entryPrice;
  const tied = Math.abs(exitPrice - active.entryPrice) < 1e-12;
  const won = active.direction === 1 ? exitPrice > active.entryPrice : exitPrice < active.entryPrice;
  const result = tied ? 'neutral' : won ? 'win' : 'loss';
  const closedAt = Date.now();

  // Histórico auditável: a simulação inteira (seed, probabilidade, cenário
  // neutro, taxa de acionamento, amostra, modo de entrada, janela simulada e
  // resultado real) fica gravada junto do sinal.
  const simulationSnapshot = active.simulation
    ? {
        ...active.simulation,
        result,
        exitPrice,
        resolvedAt: closedAt,
        closeAt: active.expiration?.closeAt ?? null,
        windowCandles: active.expiration?.candles ?? null,
        simCandles: active.simulation.expiration?.candles ?? active.simulation.simCandles ?? null,
        candlesHeld:
          active.candlesAtEntry == null ? null : Math.max(0, sequence - active.candlesAtEntry),
        entryMode: active.entryMode,
        probability: active.probability,
        pNull: active.pNull ?? null,
        fillRate: active.fillRate ?? null,
        seed: active.simulation.seed ?? null,
      }
    : null;

  const closed = {
    ...active,
    exitPrice,
    result,
    closedAt,
    simulation: simulationSnapshot,
    simulationResult: simulationSnapshot,
  };
  state.history.unshift(closed);
  state.history = state.history.slice(0, 25);
  saveState(state);

  active = null;
  lastDecisionKey = '';
  dismissAlarm();
  renderAll();
  toast(
    `${result === 'win' ? 'Acerto' : result === 'loss' ? 'Erro' : 'Empate'} · ${closed.pairLabel} ${dirShort(
      closed.direction,
    )} · ${closed.probability}%`,
  );
}

function discardActive() {
  active = null;
  dismissAlarm();
}

function cancelZoneEntry() {
  active = null;
  lastDecisionKey = '';
  dismissAlarm();
  renderAll();
  toast('Zona não foi tocada em 3 velas — sinal cancelado.');
}

function tick() {
  if (!active) {
    els.banner.hidden = true;
    return;
  }
  const now = Date.now();

  // Janela de preparo: a zona só passa a valer no horário programado. Antes
  // disso o sinal fica travado em contagem regressiva, sem disparo imediato.
  if (
    !active.announced &&
    active.entryMode === 'zone' &&
    !active.zoneArmed &&
    now >= active.entryAt
  ) {
    active.zoneArmed = true;
    active.zoneStart = sequence;
  }

  if (!active.announced) {
    if (active.entryMode === 'zone') {
      // Só considera toque em vela NOVA depois da janela abrir; a vela do print já passou.
      if (active.zoneArmed && sequence > active.zoneStart) {
        const last = series[series.length - 1];
        const touched =
          last &&
          (active.direction === 1 ? last.l <= active.entryZone : last.h >= active.entryZone);
        if (touched) fireEntry();
        else if (sequence - active.zoneStart >= active.zoneCandles) {
          cancelZoneEntry();
          return;
        }
      }
    } else if (now >= active.entryAt) {
      fireEntry();
    }
  }
  // Sinaliza no card quando o feed sintético corre mais rápido que o
  // timeframe real (velas chegando antes do relógio da vela).
  active.feedAccelerated = Boolean(
    sim?.running && Number.isFinite(sim.intervalMs) && sim.intervalMs < timeframe.seconds * 1000,
  );
  renderEntryBanner(els.banner, active, now, sequence);
  refreshSignalStatus(active, now, sequence);

  // Liquidação pelo relógio do gráfico (closeAt) EM CONJUNTO com a
  // progressão das velas: não resolve antes do fechamento da vela alvo nem
  // antes de o feed entregar as velas da janela.
  const elapsed =
    active.entered && active.candlesAtEntry != null ? sequence - active.candlesAtEntry : 0;
  const closeAt = Number.isFinite(active.expiration?.closeAt) ? active.expiration.closeAt : null;
  const candlesDone = active.entered && elapsed >= active.targetCandles;
  const clockDone = closeAt == null || now >= closeAt;
  if (candlesDone && clockDone) resolveActive();
}

/* ------------------------------------------------------------------ upload do print */

const IMAGE_EXTENSION = /\.(png|jpe?g|webp)$/i;

function showPrintPreview(file, hint) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(file);
  els.printThumb.src = previewUrl;
  els.printThumb.alt = `Prévia do print ${file.name || 'selecionado'}`;
  els.printName.textContent = file.name || 'print selecionado';
  els.printHint.textContent = hint;
  els.printPreview.hidden = false;
}

function clearPrintPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  els.printThumb.removeAttribute('src');
  els.printPreview.hidden = true;
}

function isImageFile(file) {
  return Boolean(file) && (
    !file.type ||
    file.type.startsWith('image/') ||
    IMAGE_EXTENSION.test(file.name || '')
  );
}

async function analyzeSelectedFile(file) {
  if (!file) return;
  if (analyzing) {
    toast('Aguarde a leitura do print atual.');
    return;
  }
  if (!isImageFile(file)) {
    toast('Formato não suportado. Envie PNG, JPG, JPEG ou WEBP.');
    return;
  }

  unlockAudio();
  analyzing = true;
  showPrintPreview(file, 'lendo print…');

  const label = els.analyzeBtn.querySelector('.btn-text');
  const previous = label.innerHTML;
  els.analyzeBtn.disabled = true;
  label.innerHTML = 'Lendo print…<small>processando velas</small>';

  try {
    const result = await extractChartImage(file, pair);
    const labels = await readChartLabels(file);
    if (sim) sim.stop();
    discardActive();
    lastPrint = {
      count: result.candles.length,
      confidence: result.meta.confidence,
      labels,
    };
    series = result.candles.slice();
    sequence = series.length;
    sim = new Simulator({ pair, timeframe, onCandle: handleCandle });
    sim.loadSeries(result.candles);
    sourceMode = 'print';
    els.sourceLabel.textContent = `${result.candles.length} velas lidas · simulação ancorada · confiança ${result.meta.confidence}%`;
    els.printHint.textContent = `analisado · confiança ${result.meta.confidence}%`;
    decision = evaluate(series, timeframe.seconds, {
      source: 'print',
      vision: { confidence: result.meta.confidence, count: result.candles.length },
      pair: pair.label,
      payout: payoutRatio(),
      idleMs: idleGapMs(),
      now: Date.now(),
    });
    lastPrint.pattern = decision.pattern;
    lastPrint.simulation = decision.simulation;
    signalBudget = 1;
    printMissReason =
      decision.ready && !decision.signal
        ? 'AGUARDAR — Nenhuma oportunidade de alta assertividade projetada para este print.'
        : '';
    lastDecisionKey = '';
    lastStrategyKey = '';
    renderAll();
    sim.start(state.speed);
    updateSimState();
    toast(`Print analisado · ${result.candles.length} velas · confiança ${result.meta.confidence}%`);
    maybeActivate();
  } catch (error) {
    els.printHint.textContent = 'não foi possível ler este print';
    toast(error?.message || 'Não foi possível analisar o print.');
  } finally {
    analyzing = false;
    els.analyzeBtn.disabled = false;
    label.innerHTML = previous;
  }
}

/* ------------------------------------------------------------------ alarme */

function showAlarmOverlay(signal) {
  const overlay = els.alarmOverlay;
  if (!overlay) return;
  const title = overlay.querySelector('.alarm-title');
  const sub = overlay.querySelector('.alarm-sub');
  if (title) {
    title.textContent = signal ? 'SINAL PRONTO — OPERAR AGORA' : 'TESTE DE ALARME';
  }
  if (sub) {
    sub.textContent = signal
      ? `${signal.pairLabel || pair.label} · ${dirShort(signal.direction)} · toque para dispensar`
      : 'Som repetitivo e vibração · toque para dispensar';
  }
  overlay.hidden = false;
  overlay.classList.add('show');
}

function hideAlarmOverlay() {
  const overlay = els.alarmOverlay;
  if (!overlay) return;
  overlay.hidden = true;
  overlay.classList.remove('show');
}

function dismissAlarm() {
  stopAlarm();
  hideAlarmOverlay();
  alarmPending = false;
  alarmDismissed = true;
}

function enterAppFromAlarm() {
  dismissAlarm();
  try {
    window.focus();
  } catch {
    // silencioso
  }
  try {
    document.getElementById('signalPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch {
    // silencioso
  }
}

function testAlarm() {
  if (!state.alarm) {
    toast('Ative o alarme de celular primeiro.');
    return;
  }
  unlockAudio();
  startAlarm({ sound: state.sound, vibrate: true });
  showAlarmOverlay(null);
  alarmPending = true;
  alarmDismissed = false;
  toast('Alarme de teste iniciado (auto-desliga em 4s).');
  setTimeout(() => {
    if (isAlarmRunning()) dismissAlarm();
  }, 4000);
}

function testClockAlarm() {
  if (!state.clockAlarm) {
    toast('Ative o alarme estilo relógio primeiro.');
    return;
  }
  unlockAudio();
  startAlarm({ sound: state.sound, vibrate: true });
  showAlarmOverlay(null);
  alarmPending = true;
  alarmDismissed = false;
  toast('Alarme estilo relógio de teste iniciado (auto-desliga em 4s).');
  setTimeout(() => {
    if (isAlarmRunning()) dismissAlarm();
  }, 4000);
}

/* ------------------------------------------------------------------ eventos */

function bindEvents() {
  els.pairSelect.addEventListener('change', () => {
    pair = getPair(els.pairSelect.value);
    state.pairId = pair.id;
    saveState(state);
    els.chartPair.textContent = pair.label;
    startFreshSim(true);
    toast(`Cenário de ${pair.label} recriado`);
  });

  els.tfChips.addEventListener('click', (event) => {
    const id = event.target.closest('[data-id]')?.dataset.id;
    if (!id || id === timeframe.id) return;
    timeframe = getTimeframe(id);
    state.timeframeId = id;
    saveState(state);
    paintChips(els.tfChips, TIMEFRAMES, id);
    els.chartTf.textContent = timeframe.label;
    startFreshSim(true);
  });

  els.speedChips.addEventListener('click', (event) => {
    const id = event.target.closest('[data-id]')?.dataset.id;
    if (!id) return;
    state.speed = Number(id) || 2;
    saveState(state);
    paintChips(els.speedChips, SPEEDS, String(state.speed));
    if (sim) sim.setSpeed(state.speed);
    updateSimState();
  });

  els.simBtn.addEventListener('click', () => {
    if (!sim) return;
    if (sim.running) sim.stop();
    else sim.start(state.speed);
    updateSimState();
    tick();
  });

  els.newScenarioBtn.addEventListener('click', () => {
    startFreshSim(true);
    toast('Novo cenário gerado');
  });

  els.analyzeBtn.addEventListener('click', () => {
    unlockAudio();
    // Sem capture: abre a galeria/arquivos e deixa o usuário escolher o print.
    els.fileInput.click();
  });

  els.cameraBtn.addEventListener('click', () => {
    unlockAudio();
    els.cameraInput.click();
  });

  const onFilePicked = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) analyzeSelectedFile(file);
  };
  els.fileInput.addEventListener('change', onFilePicked);
  els.cameraInput.addEventListener('change', onFilePicked);

  els.soundToggle.addEventListener('change', () => {
    state.sound = els.soundToggle.checked;
    saveState(state);
    if (state.sound) {
      unlockAudio();
      playSignalSound(true);
    }
  });

  if (els.alarmToggle) {
    els.alarmToggle.addEventListener('change', () => {
      state.alarm = els.alarmToggle.checked;
      saveState(state);
      if (state.alarm) {
        unlockAudio();
        toast('Alarme de celular ativado.');
      } else {
        dismissAlarm();
        toast('Alarme de celular desativado.');
      }
    });
  }
  if (els.alarmTestBtn) {
    els.alarmTestBtn.addEventListener('click', () => {
      unlockAudio();
      testAlarm();
    });
  }
  if (els.clockAlarmToggle) {
    els.clockAlarmToggle.addEventListener('change', () => {
      state.clockAlarm = els.clockAlarmToggle.checked;
      saveState(state);
      if (state.clockAlarm) {
        unlockAudio();
        toast('Alarme estilo relógio ativado.');
      } else {
        dismissAlarm();
        toast('Alarme estilo relógio desativado.');
      }
    });
  }
  if (els.clockAlarmTestBtn) {
    els.clockAlarmTestBtn.addEventListener('click', () => {
      unlockAudio();
      testClockAlarm();
    });
  }
  if (els.alarmDismissBtn) {
    els.alarmDismissBtn.addEventListener('click', () => {
      dismissAlarm();
    });
  }
  if (els.alarmEnterBtn) {
    els.alarmEnterBtn.addEventListener('click', () => {
      enterAppFromAlarm();
    });
  }

  const askNotifications = async () => {
    unlockAudio();
    const result = await requestNotifications();
    updateNotifyUI();
    if (result === 'granted') toast('Notificações do sistema ativadas.');
    else if (result === 'denied') toast('Permissão negada — os alertas seguem dentro do app.');
    else if (result === 'unsupported') toast('Este navegador não suporta notificações.');
    else toast('Permissão não concedida.');
  };
  els.notifyBtn.addEventListener('click', askNotifications);
  els.notifyPermissionBtn.addEventListener('click', askNotifications);

  els.clearHistoryBtn.addEventListener('click', () => {
    clearHistory(state);
    renderHistory(els.historyList, state.history);
    renderStats(els.stats, state.history);
    toast('Histórico limpo');
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    els.installBtn.hidden = false;
  });

  els.installBtn.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    try {
      await installPrompt.userChoice;
    } catch {
      // escolha cancelada
    }
    installPrompt = null;
    els.installBtn.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    els.installBtn.hidden = true;
    toast('App instalado.');
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const type = event.data?.type;
      if (type === 'alarm-dismiss') dismissAlarm();
      if (type === 'alarm-enter' || type === 'alarm-open') enterAppFromAlarm();
    });
  }

  window.addEventListener('pointerdown', () => unlockAudio(), { once: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      tick();
      // Ao voltar ao app, reexibir o destaque urgente se houver sinal
      // recém-chegado ainda não dispensado, preservando o sinal na tela.
      if (active && state.alarm && alarmPending && !alarmDismissed) {
        unlockAudio();
        startAlarm({ sound: state.sound, vibrate: true });
        showAlarmOverlay(active);
      }
    }
  });
  window.addEventListener('pageshow', () => {
    if (active && state.alarm && alarmPending && !alarmDismissed) {
      unlockAudio();
      startAlarm({ sound: state.sound, vibrate: true });
      showAlarmOverlay(active);
    }
  });
  window.addEventListener('beforeunload', () => saveState(state));
}

function updateNotifyUI() {
  const status = notifyStatus();
  const label = {
    granted: 'permitidas',
    denied: 'negadas',
    default: 'não pedidas',
    unsupported: 'indisponível',
  }[status];
  els.notifyStatus.textContent = label || status;
  els.notifyBtn.classList.toggle('granted', status === 'granted');
  els.notifyBtn.classList.toggle('denied', status === 'denied');
  els.notifyPermissionBtn.textContent =
    status === 'granted'
      ? 'Notificações ativas'
      : status === 'denied'
        ? 'Permissão negada'
        : 'Ativar notificações';

  els.notifyNote.textContent =
    status === 'granted'
      ? 'Permissão concedida. O alerta de sinal e o aviso “ENTRAR AGORA” usam notificação do sistema + som. Fora do app fechado, apenas Web Push (servidor VAPID) entrega alertas.'
      : status === 'denied'
        ? 'Permissão negada pelo navegador. Som e destaque visual continuam funcionando com o app aberto; para liberar alertas do sistema, ajuste a permissão nas configurações do site.'
        : NOTIFY_DEFAULT_NOTE;
}

init();
