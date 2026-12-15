// "Visão IA" — leitura heurística do print do gráfico.
// Não é um modelo treinado: localiza as velas por componentes conexos de
// pixels saturados (verde/vermelho), lê corpo, pavios e direção e converte
// em OHLC para o motor. A função de pixels é pura para ser testada fora
// do navegador.

const MIN_CANDLES = 12;

function backgroundOf(data, width, height) {
  const buckets = new Map();
  const stepX = Math.max(1, Math.floor(width / 120));
  const stepY = Math.max(1, Math.floor(height / 120));
  const sample = (x, y) => {
    const i = (y * width + x) * 4;
    const key = `${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`;
    const entry = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    entry.count += 1;
    entry.r += data[i];
    entry.g += data[i + 1];
    entry.b += data[i + 2];
    buckets.set(key, entry);
  };
  for (let x = 0; x < width; x += stepX) {
    sample(x, 2);
    sample(x, height - 3);
  }
  for (let y = 0; y < height; y += stepY) {
    sample(2, y);
    sample(width - 3, y);
  }
  let best = null;
  for (const entry of buckets.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  if (!best?.count) return { r: 12, g: 18, b: 28 };
  return { r: best.r / best.count, g: best.g / best.count, b: best.b / best.count };
}

/**
 * Segmenta pixels coloridos (velas) e ignora grade, textos e painéis:
 * a grade/labels são acinzentados, as velas são verdes/vermelhas saturadas.
 */
export function extractCandlesFromPixels(data, width, height) {
  const empty = (reason) => ({
    candles: [],
    meta: { count: 0, rejected: 0, confidence: 0, reason },
  });
  if (!data || width < 24 || height < 24) return empty('Imagem muito pequena para leitura.');

  const bg = backgroundOf(data, width, height);
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (data[i + 3] < 40) continue;
      const distance = Math.abs(r - bg.r) + Math.abs(g - bg.g) + Math.abs(b - bg.b);
      const saturation = Math.max(r, g, b) - Math.min(r, g, b);
      if (distance > 60 && saturation >= 45) mask[y * width + x] = 1;
    }
  }

  const visited = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const components = [];
  const maxArea = width * height * 0.05;

  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || visited[start]) continue;
    let sp = 0;
    stack[sp] = start;
    sp += 1;
    visited[start] = 1;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let area = 0;
    let overflow = false;
    const pixels = [];

    while (sp > 0) {
      sp -= 1;
      const index = stack[sp];
      const x = index % width;
      const y = (index - x) / width;
      area += 1;
      if (area > maxArea) overflow = true;
      if (!overflow) pixels.push(index);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0) {
        const next = index - 1;
        if (mask[next] && !visited[next]) {
          visited[next] = 1;
          stack[sp] = next;
          sp += 1;
        }
      }
      if (x < width - 1) {
        const next = index + 1;
        if (mask[next] && !visited[next]) {
          visited[next] = 1;
          stack[sp] = next;
          sp += 1;
        }
      }
      if (y > 0) {
        const next = index - width;
        if (mask[next] && !visited[next]) {
          visited[next] = 1;
          stack[sp] = next;
          sp += 1;
        }
      }
      if (y < height - 1) {
        const next = index + width;
        if (mask[next] && !visited[next]) {
          visited[next] = 1;
          stack[sp] = next;
          sp += 1;
        }
      }
    }

    if (!overflow) components.push({ minX, maxX, minY, maxY, area, pixels });
  }

  const maxComponentWidth = Math.max(6, width * 0.04);
  const candles = [];
  let rejected = 0;

  for (const component of components) {
    const w = component.maxX - component.minX + 1;
    const h = component.maxY - component.minY + 1;

    if (w > maxComponentWidth || h < 4 || h > height * 0.85) {
      rejected += 1;
      continue;
    }

    const rows = new Int32Array(h);
    for (const index of component.pixels) {
      const x = index % width;
      const y = (index - x) / width;
      rows[y - component.minY] += 1;
    }
    let maxRow = 0;
    for (let i = 0; i < h; i += 1) maxRow = Math.max(maxRow, rows[i]);
    if (maxRow < 2) {
      rejected += 1;
      continue;
    }

    const bodyThreshold = Math.max(2, Math.round(maxRow * 0.55));
    let bodyTop = -1;
    let bodyBottom = -1;
    for (let i = 0; i < h; i += 1) {
      if (rows[i] < bodyThreshold) continue;
      if (bodyTop === -1) bodyTop = component.minY + i;
      bodyBottom = component.minY + i;
    }
    if (bodyTop === -1 || bodyBottom - bodyTop < 1) {
      rejected += 1;
      continue;
    }

    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    let sumX = 0;
    for (const index of component.pixels) {
      const x = index % width;
      const y = (index - x) / width;
      if (y < bodyTop || y > bodyBottom) continue;
      r += data[index * 4];
      g += data[index * 4 + 1];
      b += data[index * 4 + 2];
      sumX += x;
      count += 1;
    }
    if (!count) {
      rejected += 1;
      continue;
    }

    const red = r / count;
    const green = g / count;
    const blue = b / count;
    const bullish = green > red + 12 && green >= blue - 18;
    const bearish = red > green + 12 && red >= blue - 18;
    if (!bullish && !bearish) {
      rejected += 1;
      continue;
    }

    candles.push({
      wickTop: component.minY,
      wickBottom: component.maxY,
      bodyTop,
      bodyBottom,
      bullish,
      x: sumX / count,
      widthPx: w,
    });
  }

  if (!candles.length) {
    return empty('Não encontrei velas verdes/vermelhas. Envie um print nítido, sem menus por cima.');
  }

  // Remove elementos muito maiores que a mediana (indicadores, formas).
  const heights = candles.map((c) => c.wickBottom - c.wickTop).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)] || 1;
  const filtered = candles
    .filter((c) => c.wickBottom - c.wickTop <= median * 6)
    .sort((a, b) => a.x - b.x);
  rejected += candles.length - filtered.length;

  const total = filtered.length + rejected;
  const confidence = Math.max(
    20,
    Math.min(
      98,
      Math.round(100 - (rejected / Math.max(1, total)) * 55 - (filtered.length < 18 ? 8 : 0)),
    ),
  );

  return {
    candles: filtered,
    meta: {
      count: filtered.length,
      rejected,
      confidence,
      reason:
        filtered.length < MIN_CANDLES
          ? 'Poucas velas reconhecidas. Recorte apenas a área do gráfico.'
          : '',
    },
  };
}

/** Converte as velas em pixels para preços na escala do par escolhido. */
export function scaleCandlesToPrice(raw, pair) {
  if (!raw.length) return [];
  const top = Math.min(...raw.map((c) => c.wickTop));
  const bottom = Math.max(...raw.map((c) => c.wickBottom));
  const span = Math.max(4, bottom - top);
  const amplitude = pair.base * 0.006;
  const price = (y) => pair.base - ((y - top) / span - 0.5) * 2 * amplitude;

  return raw.map((c, index) => {
    const open = price(c.bullish ? c.bodyBottom : c.bodyTop);
    const close = price(c.bullish ? c.bodyTop : c.bodyBottom);
    const high = price(c.wickTop);
    const low = price(c.wickBottom);
    return {
      t: index,
      o: open,
      h: Math.max(high, open, close),
      l: Math.min(low, open, close),
      c: close,
    };
  });
}

function loadBitmap(file) {
  if ('createImageBitmap' in window) {
    return createImageBitmap(file).catch(() => loadFromImageElement(file));
  }
  return loadFromImageElement(file);
}

function loadFromImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não consegui abrir essa imagem.'));
    };
    img.src = url;
  });
}

const PAIR_PATTERNS = [
  { id: 'XAUUSD', label: 'XAU/USD', re: /\b(XAU|GOLD|OURO)\s*\/?\s*USD\b/i },
  { id: 'BTCUSD', label: 'BTC/USD', re: /\b(BTC|BITCOIN)\s*\/?\s*USD\b/i },
  { id: 'ETHUSD', label: 'ETH/USD', re: /\b(ETH|ETHEREUM)\s*\/?\s*USD\b/i },
  { id: 'EURJPY', label: 'EUR/JPY', re: /\bEUR\s*\/?\s*JPY\b/i },
  { id: 'EURUSD', label: 'EUR/USD', re: /\bEUR\s*\/?\s*USD\b/i },
  { id: 'GBPUSD', label: 'GBP/USD', re: /\bGBP\s*\/?\s*USD\b/i },
  { id: 'USDJPY', label: 'USD/JPY', re: /\bUSD\s*\/?\s*JPY\b/i },
  { id: 'AUDUSD', label: 'AUD/USD', re: /\bAUD\s*\/?\s*USD\b/i },
  { id: 'USDCAD', label: 'USD/CAD', re: /\bUSD\s*\/?\s*CAD\b/i },
];

const TF_PATTERNS = [
  { id: '15s', label: '15s', re: /\b15\s*s(eg)?\b/i },
  { id: '30s', label: '30s', re: /\b30\s*s(eg)?\b/i },
  { id: '10s', label: '10s', re: /\b10\s*s(eg)?\b/i },
  { id: '5s', label: '5s', re: /\b5\s*s(eg)?\b/i },
  { id: '1s', label: '1s', re: /\b1\s*s(eg)?\b/i },
  { id: '5m', label: '5m', re: /\b5\s*m(in)?\b/i },
  { id: '1m', label: '1m', re: /\b1\s*m(in)?\b/i },
];

const OTC_IDS = { EURUSD: 'OTC-EURUSD', GBPUSD: 'OTC-GBPUSD', USDJPY: 'OTC-USDJPY' };

/** Procura par e timeframe em qualquer texto detectado (OCR ou nome do arquivo). */
export function parseChartLabels(values = []) {
  const text = values.filter(Boolean).join(' ');
  let pairId = null;
  let pairLabel = null;
  for (const item of PAIR_PATTERNS) {
    if (item.re.test(text)) {
      pairId = item.id;
      pairLabel = item.label;
      break;
    }
  }
  if (pairId && /\bOTC\b/i.test(text) && OTC_IDS[pairId]) {
    pairId = OTC_IDS[pairId];
    pairLabel = `${pairLabel} OTC`;
  }

  let timeframeId = null;
  let timeframeLabel = null;
  for (const item of TF_PATTERNS) {
    if (item.re.test(text)) {
      timeframeId = item.id;
      timeframeLabel = item.label;
      break;
    }
  }
  return { values, pairId, pairLabel, timeframeId, timeframeLabel };
}

/**
 * Tenta ler o texto visível no print. A Text Detection API só existe em
 * alguns navegadores; sem ela o app segue com a seleção manual e avisa.
 * O nome do arquivo é usado como segunda pista (ex.: EURUSD_1m.png).
 */
export async function readChartLabels(file) {
  let supported = false;
  let values = [];
  let source = 'none';

  if (typeof window !== 'undefined' && 'TextDetector' in window) {
    try {
      const bitmap = await loadBitmap(file);
      const detector = new window.TextDetector();
      const blocks = await detector.detect(bitmap);
      values = blocks.map((block) => block.rawValue).filter(Boolean);
      supported = true;
      source = 'ocr';
    } catch {
      supported = false;
    }
  }

  const fromOcr = parseChartLabels(values);
  const fromFile = parseChartLabels([file?.name || '']);
  const pairId = fromOcr.pairId || fromFile.pairId || null;
  const timeframeId = fromOcr.timeframeId || fromFile.timeframeId || null;
  return {
    supported,
    values,
    pairId,
    pairLabel: fromOcr.pairId ? fromOcr.pairLabel : fromFile.pairId ? fromFile.pairLabel : null,
    timeframeId,
    timeframeLabel: fromOcr.timeframeId
      ? fromOcr.timeframeLabel
      : fromFile.timeframeId
        ? fromFile.timeframeLabel
        : null,
    source: pairId || timeframeId ? (fromOcr.pairId || fromOcr.timeframeId ? 'ocr' : 'arquivo') : source,
  };
}

export async function extractChartImage(file, pair) {
  const bitmap = await loadBitmap(file);
  const maxWidth = 1400;
  const scale = Math.min(1, maxWidth / (bitmap.width || maxWidth));
  const width = Math.max(40, Math.round((bitmap.width || maxWidth) * scale));
  const height = Math.max(40, Math.round((bitmap.height || maxWidth) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas indisponível neste navegador.');
  ctx.drawImage(bitmap, 0, 0, width, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  const result = extractCandlesFromPixels(imageData.data, width, height);

  if (result.meta.count < MIN_CANDLES) {
    throw new Error(
      result.meta.reason ||
        'Não encontrei velas suficientes. Envie um print nítido, apenas com o gráfico de velas.',
    );
  }

  return {
    candles: scaleCandlesToPrice(result.candles, pair),
    meta: result.meta,
  };
}
