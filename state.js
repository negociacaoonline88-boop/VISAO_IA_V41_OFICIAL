// Persistência local de configurações, cenário e histórico.
// Mantém o app útil após fechar/reabrir e já serve de base para o
// armazenamento nativo (Capacitor Preferences) no futuro.

const KEY = 'visao-ia:state:v1';

export const DEFAULT_STATE = {
  pairId: 'EURUSD',
  timeframeId: '15s',
  speed: 2,
  sound: true,
  alarm: false,
  clockAlarm: false,
  // Payout em % pago no acerto, usado no resultado líquido simulado.
  payout: 87,
  history: [],
};

export function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_STATE,
      ...parsed,
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, 25) : [],
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        pairId: state.pairId,
        timeframeId: state.timeframeId,
        speed: state.speed,
        sound: state.sound,
        alarm: state.alarm,
        clockAlarm: state.clockAlarm,
        payout: state.payout,
        history: (state.history || []).slice(0, 25),
      }),
    );
  } catch {
    // Armazenamento indisponível (modo privado) — o app segue funcionando.
  }
}

export function clearHistory(state) {
  state.history = [];
  saveState(state);
}
