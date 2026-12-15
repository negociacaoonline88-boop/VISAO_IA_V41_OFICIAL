const CACHE = 'visao-ia-v41';

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './src/app.js',
  './src/state.js',
  './src/data/pairs.js',
  './src/core/candles.js',
  './src/core/indicators.js',
  './src/core/regime.js',
  './src/core/strategies.js',
  './src/core/backtest.js',
  './src/core/priceAction.js',
  './src/core/candleSet.js',
  './src/core/decision.js',
  './src/core/simulator.js',
  './src/core/scenario.js',
  './src/core/timing.js',
  './src/core/vision.js',
  './src/ui/alerts.js',
  './src/ui/chart.js',
  './src/ui/format.js',
  './src/ui/render.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      // Cache individual: um asset indisponível não impede o app de funcionar.
      await Promise.allSettled(SHELL.map((url) => cache.add(url)));
      await self.skipWaiting();
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => null);

      if (request.mode === 'navigate') {
        return (await network) || cached || (await cache.match('./index.html')) || Response.error();
      }
      return cached || (await network) || Response.error();
    })(),
  );
});

// Alerta de sinal mesmo com o app em segundo plano/fechado quando um
// servidor Web Push (VAPID) enviar a mensagem. O servidor não faz parte
// desta versão estática; o listener já está pronto para recebê-lo.
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(payload.title || 'Visão IA', {
      body: payload.body || 'Novo sinal disponível no motor.',
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: payload.tag || 'visao-ia-push',
      renotify: true,
      lang: 'pt-BR',
      data: { url: payload.url || './' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  const action = event.action;
  event.notification.close();
  const target = event.notification.data?.url || './';
  const clientsPromise = self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (action === 'dismiss') {
    event.waitUntil(
      clientsPromise.then((clients) => {
        for (const client of clients) {
          try {
            client.postMessage({ type: 'alarm-dismiss' });
          } catch {
            // silencioso
          }
        }
      }),
    );
    return;
  }
  event.waitUntil(
    clientsPromise.then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          try {
            client.focus();
            client.postMessage({ type: action === 'enter' ? 'alarm-enter' : 'alarm-open' });
          } catch {
            // silencioso
          }
          return;
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
