import { ema } from '../core/candles.js';

const UP = '#2ee6a7';
const DOWN = '#ff5d7a';
const EMA_COLOR = 'rgba(106, 169, 255, 0.9)';
const GRID = 'rgba(37, 56, 78, 0.55)';
const TEXT = '#8ba0b6';

export class PriceChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.last = null;
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.observer = new ResizeObserver(() => {
      this.resize();
      if (this.last) this.draw(this.last);
    });
    this.observer.observe(canvas.parentElement || canvas);
    this.resize();
  }

  resize() {
    const box = this.canvas.parentElement?.getBoundingClientRect();
    const width = Math.max(240, Math.round(box?.width || this.canvas.clientWidth || 320));
    const height = Math.max(150, Math.round(box?.height || 190));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = '100%';
    this.canvas.style.height = `${height}px`;
  }

  draw(payload) {
    this.last = payload;
    const { candles = [], decision = null, active = null, pair = null } = payload || {};
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.width || 320;
    const h = this.height || 190;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!candles.length) {
      ctx.fillStyle = TEXT;
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText('Sem velas para desenhar', 14, h / 2);
      return;
    }

    const pad = { top: 12, right: 58, bottom: 16, left: 8 };
    const visibleCount = Math.max(22, Math.min(64, Math.floor(w / 8.5)));
    const visible = candles.slice(-visibleCount);
    const closes = candles.map((c) => c.c);
    const emaSeries = ema(closes, 9).slice(-visible.length);

    let min = Math.min(...visible.map((c) => c.l));
    let max = Math.max(...visible.map((c) => c.h));
    min = Math.min(min, ...emaSeries);
    max = Math.max(max, ...emaSeries);

    const support = decision?.ctx?.support;
    const resistance = decision?.ctx?.resistance;
    if (Number.isFinite(support)) min = Math.min(min, support);
    if (Number.isFinite(resistance)) max = Math.max(max, resistance);
    if (active?.entryPrice) {
      min = Math.min(min, active.entryPrice);
      max = Math.max(max, active.entryPrice);
    }

    const rawSpan = Math.max(max - min, 1e-9);
    min -= rawSpan * 0.07;
    max += rawSpan * 0.07;
    const span = max - min;
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const xAt = (i) => pad.left + (i + 0.5) * (plotW / visible.length);
    const yAt = (p) => pad.top + ((max - p) / span) * plotH;

    // Grade horizontal
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 5]);
    for (let i = 0; i <= 3; i += 1) {
      const y = pad.top + (plotH / 3) * i;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Zonas relevantes
    if (Number.isFinite(resistance) && resistance <= max && resistance >= min) {
      ctx.strokeStyle = 'rgba(255, 194, 71, 0.55)';
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.left, yAt(resistance));
      ctx.lineTo(pad.left + plotW, yAt(resistance));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255, 194, 71, 0.8)';
      ctx.font = '9px system-ui, sans-serif';
      ctx.fillText('R', pad.left + 2, yAt(resistance) - 3);
    }
    if (Number.isFinite(support) && support <= max && support >= min) {
      ctx.strokeStyle = 'rgba(106, 169, 255, 0.5)';
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.left, yAt(support));
      ctx.lineTo(pad.left + plotW, yAt(support));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(106, 169, 255, 0.85)';
      ctx.font = '9px system-ui, sans-serif';
      ctx.fillText('S', pad.left + 2, yAt(support) + 10);
    }

    // Velas
    const bodyW = Math.max(1.5, Math.min(9, (plotW / visible.length) * 0.62));
    visible.forEach((c, index) => {
      const x = xAt(index);
      const up = c.c >= c.o;
      const color = up ? UP : DOWN;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = Math.max(1, bodyW * 0.22);
      ctx.beginPath();
      ctx.moveTo(x, yAt(c.h));
      ctx.lineTo(x, yAt(c.l));
      ctx.stroke();

      const bodyTop = yAt(Math.max(c.o, c.c));
      const bodyBottom = yAt(Math.min(c.o, c.c));
      const bodyHeight = Math.max(1, bodyBottom - bodyTop);
      ctx.fillRect(x - bodyW / 2, bodyTop, bodyW, bodyHeight);
    });

    // Média visual (EMA 9)
    ctx.strokeStyle = EMA_COLOR;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    emaSeries.forEach((value, index) => {
      const x = xAt(index);
      const y = yAt(value);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Linha de entrada da operação ativa
    if (active?.entryPrice && active.entryPrice <= max && active.entryPrice >= min) {
      const y = yAt(active.entryPrice);
      ctx.strokeStyle = active.direction === 1 ? UP : DOWN;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = active.direction === 1 ? UP : DOWN;
      ctx.beginPath();
      const px = pad.left + plotW;
      ctx.moveTo(px, y - 4);
      ctx.lineTo(px + 6, y);
      ctx.lineTo(px, y + 4);
      ctx.closePath();
      ctx.fill();
    }

    // Último preço
    const last = visible[visible.length - 1];
    const lastY = yAt(last.c);
    ctx.fillStyle = last.c >= last.o ? UP : DOWN;
    ctx.fillRect(pad.left + plotW + 3, lastY - 8, pad.right - 6, 16);
    ctx.fillStyle = '#05100c';
    ctx.font = '600 9px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const label = pair ? last.c.toFixed(pair.digits) : last.c.toFixed(4);
    ctx.fillText(label, pad.left + plotW + 6, lastY + 0.5);

    // Escala lateral (topo/base)
    ctx.fillStyle = 'rgba(139,160,182,0.6)';
    ctx.font = '8px system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(max.toFixed(pair?.digits ?? 4), pad.left + plotW + 6, pad.top + 7);
    ctx.fillText(min.toFixed(pair?.digits ?? 4), pad.left + plotW + 6, h - pad.bottom + 3);
  }
}
