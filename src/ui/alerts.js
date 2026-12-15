// Som, vibração e notificações do sistema. A permissão de notificação é
// sempre pedida por gesto do usuário; fora da aba/app o navegador pode
// limitar timers e a entrega exige permissão (Web Push real precisa de
// servidor com chaves VAPID — não incluído neste app estático).

let audioCtx = null;
let unlocked = false;
let alarmTimer = null;
let alarmRunning = false;

function context() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

export function unlockAudio() {
  const ctx = context();
  if (!ctx) return;
  unlocked = true;
  if (ctx.state === 'suspended') ctx.resume();
}

function tone(freq, start, duration, type = 'sine', volume = 0.18) {
  const ctx = context();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  const t0 = ctx.currentTime + start;
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.03);
}

export function playSignalSound(enabled) {
  if (!enabled || !unlocked) return;
  tone(660, 0, 0.14, 'sine', 0.16);
  tone(880, 0.16, 0.2, 'sine', 0.16);
}

export function playEntrySound(enabled) {
  if (!enabled || !unlocked) return;
  tone(920, 0, 0.1, 'square', 0.12);
  tone(1180, 0.13, 0.1, 'square', 0.12);
  tone(1480, 0.26, 0.22, 'square', 0.13);
}

export function vibrate(pattern) {
  if (!unlocked) return;
  if (navigator.vibrate) {
    try {
      navigator.vibrate(pattern);
    } catch {
      // silencioso
    }
  }
}

export function notifySupported() {
  return 'Notification' in window;
}

export function notifyStatus() {
  if (!('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function requestNotifications() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export async function notify(title, body, options = {}) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  const payload = {
    body,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    lang: 'pt-BR',
    tag: 'visao-ia',
    renotify: true,
    ...options,
  };
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.showNotification(title, payload);
      return true;
    }
    new Notification(title, payload);
    return true;
  } catch {
    try {
      new Notification(title, payload);
      return true;
    } catch {
      return false;
    }
  }
}

export function isAlarmRunning() {
  return alarmRunning;
}

export function startAlarm({ sound = true, vibrate: vib = true, repeatMs = 1100 } = {}) {
  if (alarmTimer) return;
  alarmRunning = true;
  try {
    document.body?.classList.add('alarm-active');
  } catch {
    // silencioso
  }
  const cycle = () => {
    if (!alarmRunning) return;
    if (sound && unlocked) {
      tone(880, 0, 0.12, 'square', 0.2);
      tone(1100, 0.14, 0.12, 'square', 0.2);
      tone(880, 0.28, 0.18, 'square', 0.22);
    }
    if (vib) vibrate([180, 80, 180, 80, 320]);
  };
  cycle();
  alarmTimer = setInterval(cycle, repeatMs);
}

export function stopAlarm() {
  alarmRunning = false;
  if (alarmTimer) {
    clearInterval(alarmTimer);
    alarmTimer = null;
  }
  try {
    document.body?.classList.remove('alarm-active');
  } catch {
    // silencioso
  }
  if (navigator.vibrate) {
    try {
      navigator.vibrate(0);
    } catch {
      // silencioso
    }
  }
}

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('./sw.js');
  } catch {
    return null;
  }
}
