import {
  clockSpan,
  dirLabel,
  dirShort,
  fmtDuration,
  fmtPrice,
  fmtTime,
  fmtTimeShort,
} from './format.js';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

const dirClass = (direction) => (direction === 1 ? 'buy' : 'sell');

function blockChips(blocks) {
  if (!blocks?.length) return '';
  return `<div class="block-row">${blocks
    .map((b) => `<span class="block-chip">${esc(b.text)}</span>`)
    .join('')}</div>`;
}

function candleSetBlock(set, { wait = false } = {}) {
  if (!set) return '';
  const blocked = Boolean(set.blocked || wait);
  const score = Number.isFinite(set.score) ? set.score : 0;
  const candles = Number.isFinite(set.expirationCandles) ? set.expirationCandles : 1;
  const lines =
    Array.isArray(set.justificationLines) && set.justificationLines.length
      ? set.justificationLines
      : [set.justification || ''];
  const reasons = (set.blockReasons || []).filter(Boolean);
  const verdict =
    wait && set.verdict && set.verdict !== 'BLOQUEADO' ? 'BLOQUEADO' : set.verdict || 'BLOQUEADO';
  const setVerdict =
    set.verdict && set.verdict !== verdict ? `<span>Conjunto: ${esc(set.verdict)}</span>` : '';
  return `
    <div class="candle-set${blocked ? ' blocked' : ''}">
      <div class="candle-set-head">
        <b>Conjunto de velas · ${esc(set.diagnosis || '—')}</b>
        <span class="candle-set-score">${score}/100</span>
      </div>
      <div class="candle-set-meta">
        <span>Veredito: ${esc(verdict)}</span>
        ${setVerdict}
        <span>Expiração sugerida: ${candles} ${candles === 1 ? 'vela' : 'velas'}</span>
      </div>
      <div class="candle-set-lines">
        ${lines.filter(Boolean).map((line) => `<span>${esc(line)}</span>`).join('')}
      </div>
      ${
        reasons.length
          ? `<div class="candle-set-reasons">${reasons
              .map((reason) => `<span>${esc(reason)}</span>`)
              .join('')}</div>`
          : ''
      }
    </div>
  `;
}

function statusLine(active, now = Date.now(), seriesLength = 0) {
  if (!active) return '—';
  if (!active.announced && active.entryMode === 'zone' && active.zoneArmed) {
    const left = Math.max(0, active.zoneCandles - Math.max(0, seriesLength - active.zoneStart));
    return `Aguardando toque · ${left} velas`;
  }
  if (!active.announced) {
    return `${active.entryMode === 'zone' ? 'Janela abre em' : 'Executa em'} ${clockSpan(
      active.entryAt - now,
    )}`;
  }
  if (now - active.entryAt < 2200) return 'ENTRAR AGORA';
  const elapsed =
    active.candlesAtEntry == null ? 0 : Math.min(active.targetCandles, seriesLength - active.candlesAtEntry);
  return `Em andamento · ${Math.max(0, elapsed)}/${active.targetCandles} ${active.targetCandles === 1 ? 'vela' : 'velas'}`;
}

export function renderEntryBanner(el, active, now, seriesLength) {
  if (!active) {
    el.hidden = true;
    el.dataset.mode = '';
    return;
  }

  const zonePending = !active.announced && active.entryMode === 'zone' && active.zoneArmed;
  const target = Math.max(1, active.targetCandles);
  const elapsed =
    active.entered && active.candlesAtEntry != null
      ? Math.max(0, seriesLength - active.candlesAtEntry)
      : 0;
  const zoneLeft = Math.max(0, active.zoneCandles - Math.max(0, seriesLength - active.zoneStart));
  const mode = zonePending
    ? 'zone'
    : !active.announced
      ? 'armed'
      : now - active.entryAt < 2200
        ? 'urgent'
        : 'live';

  if (el.hidden || el.dataset.mode !== mode) {
    el.dataset.mode = mode;
    el.hidden = false;
    el.className = `entry-banner ${mode}`;
    el.innerHTML = `
      <div class="entry-top">
        <span class="entry-state" id="entryState"></span>
        <span class="entry-clock num" id="entryClock"></span>
      </div>
      <div class="entry-bottom">
        <span class="entry-hint" id="entryHint"></span>
        <span class="entry-right" id="entryRight"></span>
      </div>
      <div class="entry-track"><i id="entryFill"></i></div>
    `;
  }

  const expiration = fmtDuration(active.expiration?.seconds);
  const candleWord = target === 1 ? 'vela' : 'velas';
  let stateLine;
  let clock;
  let hint;
  let right;
  let progress;

  if (zonePending) {
    stateLine = 'AGUARDANDO TOQUE';
    clock = fmtPrice(active.entryZone, active.digits);
    hint = `zona · ${zoneLeft} velas restantes`;
    right = `expira ${expiration} após entrada`;
    progress = ((active.zoneCandles - zoneLeft) / active.zoneCandles) * 100;
  } else if (!active.announced) {
    stateLine = active.entryMode === 'zone' ? 'ZONA PROGRAMADA' : 'ENTRADA PROGRAMADA';
    clock = fmtTime(active.entryAt);
    hint = `${active.entryMode === 'zone' ? 'Janela abre em' : 'Executa em'} ${clockSpan(
      active.entryAt - now,
    )}`;
    right =
      active.entryMode === 'zone'
        ? `zona ${fmtPrice(active.entryZone, active.digits)} · expira ${expiration}`
        : `expira ${expiration} · ${target} ${candleWord}`;
    progress = 100 - ((active.entryAt - now) / (active.leadMs || 1)) * 100;
  } else {
    const urgent = mode === 'urgent';
    stateLine = urgent ? 'ENTRAR AGORA' : 'OPERAÇÃO EM ANDAMENTO';
    clock = fmtTime(active.entryAt);
    const feedNote = active.feedAccelerated ? ' · feed acelerado' : '';
    hint = urgent
      ? `Execução neste instante${feedNote}`
      : `${Math.min(elapsed, target)} de ${target} velas${feedNote}`;
    const closeAt = active.expiration?.closeAt;
    const closeText = Number.isFinite(closeAt) ? ` · fecha ${fmtTime(closeAt)}` : '';
    right = urgent
      ? `expira ${expiration} · ${target} ${candleWord}${closeText}`
      : `expira ${expiration}${closeText}`;
    progress = (elapsed / target) * 100;
  }

  const stateEl = el.querySelector('#entryState');
  const clockEl = el.querySelector('#entryClock');
  const hintEl = el.querySelector('#entryHint');
  const rightEl = el.querySelector('#entryRight');
  const fillEl = el.querySelector('#entryFill');
  if (stateEl) stateEl.textContent = stateLine;
  if (clockEl) clockEl.textContent = clock;
  if (hintEl) hintEl.textContent = hint;
  if (rightEl) rightEl.textContent = right;
  const safeProgress = Number.isFinite(progress) ? progress : 0;
  if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, safeProgress))}%`;
}

// Critérios próprios da estratégia: mostra o que foi cobrado dela e se
// cada critério foi cumprido, sem contradizer o sinal ou a espera.
function strategyQualityBlock(quality, { wait = false } = {}) {
  if (!quality) return '';
  const checks = (quality.checks || []).filter(Boolean);
  if (!checks.length) return '';
  const ok = Boolean(quality.ok) && !wait;
  const score = Number.isFinite(quality.score) ? quality.score : 0;
  const failed = (quality.failed || []).filter(Boolean);
  return `
    <div class="candle-set${ok ? '' : ' blocked'}">
      <div class="candle-set-head">
        <b>Critérios próprios da estratégia · ${esc(quality.label || '—')}</b>
        <span class="candle-set-score">${score}/100</span>
      </div>
      <div class="candle-set-meta">
        <span>${
          ok ? 'Critérios cumpridos' : 'Critérios não cumpridos — leitura em espera'
        }</span>
        <span>${checks.length} critérios avaliados</span>
      </div>
      <div class="candle-set-lines">
        ${checks
          .map(
            (check) =>
              `<span>${check.ok ? '✓' : '✗'} ${esc(check.label)}${
                check.hard ? ' · bloqueante' : ''
              }</span>`,
          )
          .join('')}
      </div>
      ${
        failed.length
          ? `<div class="candle-set-reasons">${failed
              .map((reason) => `<span>${esc(reason)}</span>`)
              .join('')}</div>`
          : ''
      }
    </div>
  `;
}

// Espaço até a barreira: negativo significa barreira já rompida, nunca
// "espaço livre" negativo — o card não pode se contradizer.
function spaceLine(pre) {
  if (!pre) return '';
  if (pre.espacoTexto) return pre.espacoTexto;
  const space = Number(pre.espacoLivreATR);
  if (!Number.isFinite(space)) return '';
  return space < 0
    ? `barreira rompida: preço ${Math.abs(space)} ATR além da ${pre.barreira}`
    : `espaço livre ${space} ATR até a ${pre.barreira}`;
}

function activeCard(active, pairLabel, timeframeLabel, sourceLabel) {
  const cls = dirClass(active.direction);
  const tags = (active.tags || []).slice(0, 4);
  // Nunca mostrar alerta de sentido oposto dentro do card: um "NÃO VENDER"
  // num card de CALL só confunde. Só entram avisos coerentes com o sinal.
  const cardBlocks = (active.blocks || []).filter(
    (b) => b && (b.direction == null || b.direction === active.direction),
  );
  const sim = active.simulation;
  const simExtra = [
    Number.isFinite(sim?.pNull) ? `cenário neutro ${sim.pNull}%` : '',
    sim?.fillRate != null && sim.fillRate < 1
      ? `acionamento ${Math.round(sim.fillRate * 100)}%`
      : '',
    sim?.thesisLabel ? `tese: ${sim.thesisLabel}` : '',
  ].filter(Boolean);
  const simLine = sim
    ? `<p class="sim-meta">Simulação ancorada: ${sim.runs} cenários · ${sim.sample} entradas no holdout${
        simExtra.length ? ` · ${esc(simExtra.join(' · '))}` : ''
      }</p>`
    : '';
  const tempo = active.tempoOperacao;
  const actionLine = active.acaoTecnica
    ? `<p class="sim-meta">Ação: ${esc(active.acaoTecnica)}${
        tempo
          ? ` · ${tempo.velas} ${tempo.velas === 1 ? 'vela' : 'velas'} · fecha ${esc(
              tempo.fechamentoLabel || '—',
            )} · margem ${tempo.margemSegundos}s`
          : ''
      }</p>`
    : '';
  const justificationLine = active.justificativaTrader
    ? `<p class="sim-meta">${esc(active.justificativaTrader)}</p>`
    : '';
  const premeditationLine = active.premeditacao
    ? `<p class="sim-meta">Premeditação: ${esc(
        active.premeditacao.armadilhaDescartada,
      )} · ${esc(spaceLine(active.premeditacao))} · ${esc(
        active.premeditacao.sustentacaoAteFechamento,
      )}</p>`
    : '';
  const candleSetLine = candleSetBlock(active.candleSet);
  const bank = active.bank;
  const bankLine =
    bank && bank.samples
      ? `<p class="sim-meta">Banco comparativo: ${bank.samples} amostras · ${Math.round(
          (bank.rate ?? 0) * 100,
        )}% (recente ${Math.round((bank.recentRate ?? 0) * 100)}%) · líquido ${bank.net} · DD ${
          bank.maxDrawdown
        } · payout ${Math.round((bank.payout ?? 0) * 100)}%</p>`
      : '';
  return `
    <div class="signal-top">
      <span class="pill dir ${cls}">${dirLabel(active.direction)}</span>
      <div class="prob">
        <strong>${active.probability}<small>%</small></strong>
        <span>probabilidade simulada</span>
      </div>
    </div>
    <div class="signal-title">
      <h3>${esc(active.strategyLabel)}</h3>
      <p class="muted small">${esc(pairLabel)} · ${esc(timeframeLabel)} · ${esc(sourceLabel)}${
        active.regime ? ` · ${esc(active.regime.label)}` : ''
      }</p>
      ${simLine}
      ${bankLine}
    </div>
    <p class="signal-reason">${esc(active.reason)}</p>
    ${actionLine}
    ${justificationLine}
    ${premeditationLine}
    ${candleSetLine}
    ${strategyQualityBlock(active.qualidadeEstrategia)}
    <div class="signal-grid">
      <div class="cell">
        <span>${active.entryMode === 'zone' ? 'Entrada na zona' : 'Entrada'}</span>
        <b class="num">${
          active.entryMode === 'zone' && !active.announced
            ? fmtPrice(active.entryZone, active.digits)
            : fmtTime(active.entryAt)
        }</b>
        <em id="signalStatusLine">${esc(statusLine(active))}</em>
      </div>
      <div class="cell">
        <span>Expiração</span>
        <b>${fmtDuration(active.expiration?.seconds)}</b>
        <em>${active.targetCandles} ${
          active.targetCandles === 1 ? 'vela' : 'velas'
        } · fecha ${fmtTime(active.expiration?.closeAt)}</em>
      </div>
      <div class="cell">
        <span>Preço de entrada</span>
        <b class="num">${fmtPrice(active.entryPrice, active.digits)}</b>
        <em>${active.entryMode === 'zone' ? 'na zona simulada' : 'a mercado'}</em>
      </div>
      <div class="cell">
        <span>Simulação</span>
        <b class="num">${sim ? `${sim.sample} entradas` : '—'}</b>
        <em>${sim ? `${sim.runs} cenários · holdout` : 'sem amostra'}</em>
      </div>
      <div class="cell wide">
        <span>Leitura</span>
        <b class="scenario">${esc(active.scenario)}</b>
        <em>inclinação ${esc(active.slopeText)}</em>
      </div>
    </div>
    ${blockChips(cardBlocks)}
    ${tags.length ? `<div class="tag-row">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    <p class="signal-alert-note">${
      !active.announced
        ? `Sinal programado com ${Math.round((active.leadMs || 0) / 1000)}s de antecedência (${
            active.entryBasis || 'janela de preparo'
          }). ${
            active.entryMode === 'zone'
              ? 'Alerta dispara no toque da zona; sem toque em 3 velas após a janela abrir, o sinal é cancelado. Toque no fim da vela só é operado se a janela final também passou a simulação.'
              : 'Alerta sonoro e visual no horário exato da entrada.'
          }`
        : 'Alerta sonoro e visual no horário exato da entrada · entrada sinalizada.'
    }</p>
  `;
}

function waitCard(decision, printNote = '') {
  const candidate = decision.candidate;
  const scenario = decision.ctx;
  return `
    <div class="wait-head">
      <span class="state-pill wait">AGUARDAR</span>
      <span class="muted small">sem sinal forçado</span>
    </div>
    <p class="wait-reason">${esc(
      printNote ||
        decision.waitReason ||
        (decision.signal
          ? 'Sinal identificado — aguardando a janela de execução.'
          : 'AGUARDAR — Cenário sem oportunidade clara.')
    )}</p>
    ${
      candidate
        ? `<div class="candidate">
            <span class="muted small">Leitura mais próxima</span>
            <div class="candidate-row">
              <b>${esc(candidate.label)}</b>
              <span class="score-inline">${candidate.score}%</span>
            </div>
            <p class="muted small">${esc(candidate.reason)}</p>
            ${
              candidate.quality?.failed?.length
                ? `<p class="muted small">Critérios próprios pendentes: ${esc(
                    candidate.quality.failed.slice(0, 3).join(' · '),
                  )}</p>`
                : ''
            }
          </div>`
        : ''
    }
    ${scenario ? `<p class="scenario-line">Cenário: ${esc(decisionScenario(decision))}</p>` : ''}
    ${
      decision.simulation
        ? `<p class="sim-meta">Simulação do padrão: ${decision.simulation.runs} cenários · ${
            decision.simulation.sample || 0
          } entradas no holdout · ${decision.simulation.probability}%${
            decision.simulation.ok ? '' : ` · ${esc(decision.simulation.reason)}`
          }</p>`
        : ''
    }
    ${candleSetBlock(decision.candleSet, { wait: true })}
    ${blockChips(decision.blocks)}
  `;
}

function decisionScenario(decision) {
  const ctx = decision.ctx;
  const slope = ctx.slopeNorm;
  const abs = Math.abs(slope);
  const base = abs < 0.16 ? 'Lateralidade' : slope > 0 ? 'Alta' : 'Baixa';
  const strength = abs >= 0.55 ? 'forte' : abs >= 0.26 ? 'moderada' : 'fraca';
  const zone =
    ctx.distanceToResistance <= 0.32
      ? ' · perto da resistência'
      : ctx.distanceToSupport <= 0.32
        ? ' · perto do suporte'
        : '';
  return `${base} ${strength}${zone}`;
}

export function renderSignalPanel(
  el,
  { decision, active, pair, timeframe, sourceLabel, printNote = '' },
) {
  if (active) {
    el.className = `panel signal-panel active ${dirClass(active.direction)}${active.announced ? ' is-live' : ''}`;
    el.innerHTML = activeCard(active, pair.label, timeframe.label, sourceLabel);
    return;
  }

  el.className = 'panel signal-panel';
  if (!decision || !decision.ready) {
    el.innerHTML = `
      <div class="signal-top">
        <span class="state-pill wait">AGUARDANDO</span>
        <span class="muted small">${esc(sourceLabel)}</span>
      </div>
      <div class="signal-empty">
        <h3>Envie um print ou aguarde a simulação</h3>
        <p class="muted small">O motor só libera indicação com probabilidade simulada ≥ 85%, sem conflito e sem bloqueio ativo.</p>
      </div>
    `;
    return;
  }
  el.innerHTML = waitCard(decision, printNote);
}

export function refreshSignalStatus(active, now, seriesLength) {
  const line = document.getElementById('signalStatusLine');
  if (!line || !active) return;
  line.textContent = statusLine(active, now, seriesLength);
  const panel = document.querySelector('.signal-panel');
  if (panel && active.announced) panel.classList.add('is-live');
}

const STATUS_LABEL = {
  valid: 'VÁLIDA',
  near: 'OBSERVANDO',
  blocked: 'BLOQUEIO',
  invalid: 'DESCARTADA',
};

export function renderStrategies(el, decision) {
  if (!decision?.ready || !decision.results.length) {
    el.innerHTML = '<p class="muted small">Aguardando dados para avaliar as estratégias.</p>';
    return;
  }
  el.innerHTML = `
    ${decision.results
      .map(
        (r) => `
      <div class="strat ${r.status}">
        <div class="strat-head">
          <span class="strat-name">${esc(r.label)}</span>
          <span class="strat-chip ${r.status}">${STATUS_LABEL[r.status] || 'NEUTRA'}</span>
        </div>
        <div class="bar"><i class="${r.status}" style="width:${Math.max(4, Math.min(100, r.score))}%"></i></div>
        <p class="strat-reason">${esc(r.reason)}</p>
        ${r.block ? `<span class="block-chip">${esc(r.block.text)}</span>` : ''}
        ${
          r.tags?.length
            ? `<div class="mini-tags">${r.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>`
            : ''
        }
      </div>`,
      )
      .join('')}
    <p class="sim-meta">Regime do cenário: ${esc(decision.regime?.label || '—')}${
      decision.regime?.reason ? ` — ${esc(decision.regime.reason)}` : ''
    }</p>
    <p class="footnote">Gate rígido: ≥ 85% + consenso entre as 12 leituras (3 bases + 3 de alto nível + 6 objetivas), price action, tendência, regime, visão da IA e ponto exato de entrada — estratégias da mesma família disputam a mesma tese (sem sinal repetido), as de alto nível exigem reforço de outra família e armadilhas reais bloqueiam.</p>
  `;
}

export function renderReadPanel(el, { decision, lastPrint, pair, timeframe }) {
  if (!lastPrint || !decision?.pattern) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const p = lastPrint.pattern || decision.pattern;
  const sim = lastPrint.simulation || decision.simulation;
  const labels = lastPrint.labels || {};
  let labelLine;
  if (labels.pairLabel || labels.timeframeLabel) {
    const origin = labels.source === 'ocr' ? 'OCR' : 'nome do arquivo';
    labelLine = `Rótulos lidos (${origin}): ${labels.pairLabel || '—'} · ${
      labels.timeframeLabel || '—'
    }.`;
  } else if (labels.supported) {
    labelLine = 'Texto detectado no print, mas sem par/timeframe reconhecido — confirme a seleção.';
  } else {
    labelLine = 'OCR de texto indisponível neste navegador — par/timeframe usados da seleção.';
  }
  const simLine = sim
    ? sim.ok
      ? `Simulação no fechamento do print: ${sim.runs} cenários · ${sim.sample} entradas no holdout · ${
          sim.probability
        }% · expiração ${sim.expiration.label} (${sim.expiration.candles} ${sim.expiration.candles === 1 ? 'vela' : 'velas'}) · ${
          sim.entryMode === 'zone' ? 'entrada no toque da zona' : 'entrada a mercado'
        }.`
      : `Simulação bloqueada no fechamento do print: ${sim.reason}`
    : 'Sem estrutura válida no fechamento do print — o cenário segue evoluindo com as velas novas.';

  el.hidden = false;
  el.innerHTML = `
    <div class="panel-head">
      <h2>Leitura do print</h2>
      <span class="chip soft">${lastPrint.count} velas · ${lastPrint.confidence}%</span>
    </div>
    <div class="read-chips">
      <span>${esc(p.trendLabel)}</span>
      <span>clareza ${p.clarity}%</span>
      <span>corpo médio ${p.avgBody}%</span>
      <span>rejeição ↑${p.rejectionUp}% · ↓${p.rejectionDown}%</span>
      <span>${p.flips} alternâncias</span>
    </div>
    <p class="read-zones">Zonas próximas: suporte ${fmtPrice(
      p.localSupport,
      pair.digits,
    )} · ${Math.abs(p.localSupportDistance).toFixed(1)} ATR &nbsp;|&nbsp; resistência ${fmtPrice(
      p.localResistance,
      pair.digits,
    )} · ${Math.abs(p.localResistanceDistance).toFixed(1)} ATR</p>
    <p class="read-sim ${sim?.ok ? 'ok' : ''}">${esc(simLine)}</p>
    ${candleSetBlock(decision.candleSet)}
    <p class="read-labels">${esc(labelLine)} · seleção atual: ${esc(pair.label)} ${esc(
      timeframe.label,
    )}</p>
  `;
}

export function renderStats(el, history) {
  const wins = history.filter((h) => h.result === 'win').length;
  const losses = history.filter((h) => h.result === 'loss').length;
  const neutral = history.filter((h) => h.result === 'neutral').length;
  const rate = wins + losses ? Math.round((wins / (wins + losses)) * 100) : null;

  el.innerHTML = `
    <div class="stat"><span>Sinais</span><b>${history.length}</b></div>
    <div class="stat"><span>Acertos</span><b class="up">${wins}</b></div>
    <div class="stat"><span>Erros</span><b class="down">${losses}</b></div>
    <div class="stat"><span>Empates</span><b>${neutral}</b></div>
    <div class="stat"><span>Taxa</span><b>${rate == null ? '—' : `${rate}%`}</b></div>
  `;
}

const RESULT_LABEL = {
  win: ['ACERTO', 'win'],
  loss: ['ERRO', 'loss'],
  neutral: ['EMPATE', 'neutral'],
};

export function renderHistory(el, history) {
  if (!history.length) {
    el.innerHTML = '<p class="muted small">Nenhum sinal concluído ainda. O histórico aparece aqui após a expiração.</p>';
    return;
  }
  el.innerHTML = history
    .slice(0, 12)
    .map((h) => {
      const [label, cls] = RESULT_LABEL[h.result] || ['—', 'neutral'];
      return `
        <div class="hist-row">
          <div class="hist-main">
            <span class="hist-dir ${dirClass(h.direction)}">${dirShort(h.direction)}</span>
            <b>${esc(h.pairLabel)}</b>
            <span class="muted small">${esc(h.timeframe)}</span>
          </div>
          <div class="hist-meta">
            <span class="muted small num">${fmtTimeShort(h.entryAt)}</span>
            <span class="num">${h.probability}%</span>
            <span class="res ${cls}">${label}</span>
          </div>
        </div>`;
    })
    .join('');
}
