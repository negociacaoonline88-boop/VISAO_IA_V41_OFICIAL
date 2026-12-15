// Catálogo de pares e timeframes usados pelo motor e pela interface.
// base/vol definem apenas o cenário SIMULADO (não é cotação real).

export const PAIRS = [
  { id: 'EURUSD', label: 'EUR/USD', group: 'Forex', base: 1.0865, vol: 0.00042, digits: 5 },
  { id: 'GBPUSD', label: 'GBP/USD', group: 'Forex', base: 1.2712, vol: 0.00055, digits: 5 },
  { id: 'USDJPY', label: 'USD/JPY', group: 'Forex', base: 151.42, vol: 0.06, digits: 3 },
  { id: 'AUDUSD', label: 'AUD/USD', group: 'Forex', base: 0.6584, vol: 0.00032, digits: 5 },
  { id: 'USDCAD', label: 'USD/CAD', group: 'Forex', base: 1.3542, vol: 0.0004, digits: 5 },
  { id: 'EURJPY', label: 'EUR/JPY', group: 'Forex', base: 164.12, vol: 0.08, digits: 3 },
  { id: 'OTC-EURUSD', label: 'EUR/USD OTC', group: 'OTC', base: 1.0855, vol: 0.0005, digits: 5 },
  { id: 'OTC-GBPUSD', label: 'GBP/USD OTC', group: 'OTC', base: 1.2704, vol: 0.00062, digits: 5 },
  { id: 'OTC-USDJPY', label: 'USD/JPY OTC', group: 'OTC', base: 151.66, vol: 0.07, digits: 3 },
  { id: 'XAUUSD', label: 'Ouro · XAU/USD', group: 'Ouro', base: 2418.5, vol: 1.6, digits: 2 },
  { id: 'BTCUSD', label: 'BTC/USD', group: 'Cripto', base: 67420, vol: 55, digits: 1 },
  { id: 'ETHUSD', label: 'ETH/USD', group: 'Cripto', base: 3512, vol: 4.2, digits: 2 },
];

export const TIMEFRAMES = [
  { id: '1s', label: '1s', seconds: 1, volScale: 0.34 },
  { id: '5s', label: '5s', seconds: 5, volScale: 0.48 },
  { id: '10s', label: '10s', seconds: 10, volScale: 0.6 },
  { id: '15s', label: '15s', seconds: 15, volScale: 0.7 },
  { id: '30s', label: '30s', seconds: 30, volScale: 0.85 },
  { id: '1m', label: '1m', seconds: 60, volScale: 1 },
  { id: '5m', label: '5m', seconds: 300, volScale: 1.55 },
];

export const SPEEDS = [
  { id: '1', label: '1x', value: 1 },
  { id: '2', label: '2x', value: 2 },
  { id: '4', label: '4x', value: 4 },
];

export function getPair(id) {
  return PAIRS.find((p) => p.id === id) || PAIRS[0];
}

export function getTimeframe(id) {
  return TIMEFRAMES.find((t) => t.id === id) || TIMEFRAMES[3];
}
