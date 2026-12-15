// Formatação do card: qualquer data ausente ou inválida cai em "—" em vez de
// "Invalid Date" / "NaN:NaN". O relógio da operação nunca quebra a interface.
const FALLBACK = '—';

function validDate(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function fmtTime(ms) {
  const date = validDate(ms);
  return date ? date.toLocaleTimeString('pt-BR', { hour12: false }) : FALLBACK;
}

export function fmtTimeShort(ms) {
  const date = validDate(ms);
  if (!date) return FALLBACK;
  return date.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function fmtPrice(value, digits = 5) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return FALLBACK;
  const total = Math.max(0, Math.round(value));
  if (total < 60) return `${total}s`;
  const min = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${min}m ${rest}s` : `${min}min`;
}

export function fmtPercent(value) {
  if (!Number.isFinite(value)) return FALLBACK;
  return `${Math.round(value)}%`;
}

export function candleLabel(seconds) {
  if (!Number.isFinite(seconds)) return FALLBACK;
  return seconds < 60 ? `${seconds}s` : `${seconds / 60}m`;
}

export function dirLabel(direction) {
  return direction === 1 ? 'COMPRA · CALL' : 'VENDA · PUT';
}

export function dirShort(direction) {
  return direction === 1 ? 'COMPRA' : 'VENDA';
}

export function fmtSigned(value, digits = 2) {
  if (!Number.isFinite(value)) return FALLBACK;
  const sign = value >= 0 ? '+' : '';
  return `${sign}${value.toFixed(digits).replace('.', ',')}`;
}

export function clockSpan(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value)) return FALLBACK;
  const total = Math.max(0, Math.ceil(value / 1000));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}
