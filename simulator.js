// Simulador de cenário (não é feed real). Gera fases de impulso, pullback,
// retomada, consolidação e exaustão para exercitar as mesmas 3 estratégias
// usadas na leitura de print. Puro JS: roda em Node para testes.

const randInt = (n) => Math.floor(Math.random() * n);

export class Simulator {
  constructor({ pair, timeframe, onCandle = () => {} }) {
    this.pair = pair;
    this.timeframe = timeframe;
    this.onCandle = onCandle;
    this.basePrice = pair.base;
    // pair.vol já é a amplitude absoluta por vela (0,00042 no EUR/USD;
    // 55 no BTC). Multiplicar pelo preço-base gerava velas enormes e até
    // preços negativos em cripto/ouro/JPY.
    this.rangeRef = Math.max((pair.vol ?? pair.base * 0.0004) * timeframe.volScale, 1e-9);
    this.price = pair.base;
    this.trendDir = Math.random() < 0.5 ? 1 : -1;
    this.phase = 'range';
    this.phaseLeft = 4;
    this.candles = [];
    this.timer = null;
    this.speed = 2;
    this.intervalMs = 900;
    this.counter = 0;
  }

  get running() {
    return this.timer !== null;
  }

  seed(count = 90) {
    this.candles = [];
    this.price = this.basePrice;
    const now = Date.now();
    for (let i = count; i > 0; i -= 1) {
      this.candles.push(this.nextCandle(now - i * 1000));
    }
    return this.candles.slice();
  }

  loadSeries(candles) {
    if (!candles?.length) return [];
    this.candles = candles.slice(-180);
    const last = this.candles[this.candles.length - 1];
    this.price = last.c;
    // Ancora o cenário no print: volatilidade e centro de preço passam a ser
    // os do gráfico lido, em vez da escala genérica do par.
    this.basePrice = last.c;
    const ranges = this.candles
      .slice(-14)
      .map((c) => c.h - c.l)
      .sort((a, b) => a - b);
    const medianRange = ranges[Math.floor(ranges.length / 2)];
    if (medianRange > 1e-9) this.rangeRef = medianRange;

    const closes = this.candles.slice(-10).map((c) => c.c);
    const slope = closes[closes.length - 1] - closes[0];
    if (Math.abs(slope) > this.rangeRef * 0.4) this.trendDir = Math.sign(slope);

    this.phase = 'range';
    this.phaseLeft = 2 + randInt(2);
    return this.candles.slice();
  }

  nextCandle(t = Date.now()) {
    if (this.phaseLeft <= 0) this.#nextPhase();
    const phase = this.phase;
    const dirBias =
      phase === 'pullback'
        ? -this.trendDir
        : phase === 'range'
          ? Math.random() < 0.5
            ? 1
            : -1
          : this.trendDir;

    let bodyFrac = 0.5;
    let wickUp = 0.22;
    let wickDown = 0.22;

    if (phase === 'impulse') {
      bodyFrac = 0.68 + Math.random() * 0.16;
      wickUp = 0.08 + Math.random() * 0.08;
      wickDown = 0.08 + Math.random() * 0.08;
    } else if (phase === 'pullback') {
      bodyFrac = 0.3 + Math.random() * 0.15;
      if (this.trendDir === 1) {
        wickDown = 0.32 + Math.random() * 0.3;
        wickUp = 0.08 + Math.random() * 0.1;
      } else {
        wickUp = 0.32 + Math.random() * 0.3;
        wickDown = 0.08 + Math.random() * 0.1;
      }
    } else if (phase === 'resume') {
      bodyFrac = 0.62 + Math.random() * 0.16;
      wickUp = 0.08 + Math.random() * 0.08;
      wickDown = 0.08 + Math.random() * 0.08;
    } else if (phase === 'range') {
      bodyFrac = 0.26 + Math.random() * 0.2;
      wickUp = 0.22 + Math.random() * 0.2;
      wickDown = 0.22 + Math.random() * 0.2;
    } else if (phase === 'exhaust') {
      const shrink = Math.max(0.18, 0.55 - (3 - this.phaseLeft) * 0.1);
      bodyFrac = shrink;
      if (this.trendDir === 1) {
        wickUp = 0.5 + Math.random() * 0.4;
        wickDown = 0.1;
      } else {
        wickUp = 0.1;
        wickDown = 0.5 + Math.random() * 0.4;
      }
    }

    const rangeSize = this.rangeRef * (0.85 + Math.random() * 0.45);
    const bodySize = rangeSize * bodyFrac;
    const open = this.price;
    const noise = (Math.random() - 0.5) * rangeSize * 0.14;
    let close = open + dirBias * bodySize * 0.92 + noise;

    // Evita fuga infinita do preço-base no cenário simulado.
    const limit = this.basePrice * 0.025;
    const deviation = close - this.basePrice;
    if (Math.abs(deviation) > limit) {
      close += -Math.sign(deviation) * (Math.abs(deviation) - limit) * 0.55;
    }

    const high = Math.max(open, close) + rangeSize * wickUp * (0.7 + Math.random() * 0.6);
    const low = Math.min(open, close) - rangeSize * wickDown * (0.7 + Math.random() * 0.6);

    const candle = { t, o: open, h: high, l: low, c: close };
    this.price = close;
    this.phaseLeft -= 1;
    this.counter += 1;
    return candle;
  }

  #nextPhase() {
    if (this.phase === 'impulse') {
      if (Math.random() < 0.72) {
        this.phase = 'pullback';
        this.phaseLeft = 1 + randInt(2);
      } else {
        this.phase = 'range';
        this.phaseLeft = 5 + randInt(4);
      }
      return;
    }
    if (this.phase === 'pullback') {
      this.phase = 'resume';
      this.phaseLeft = 1 + randInt(2);
      return;
    }
    if (this.phase === 'resume') {
      if (Math.random() < 0.45) {
        if (Math.random() < 0.25) this.trendDir = -this.trendDir;
        this.phase = 'impulse';
        this.phaseLeft = 4 + randInt(3);
      } else {
        this.phase = 'range';
        this.phaseLeft = 4 + randInt(4);
      }
      return;
    }
    if (this.phase === 'exhaust') {
      this.trendDir = -this.trendDir;
      this.phase = 'impulse';
      this.phaseLeft = 4 + randInt(3);
      return;
    }

    const roll = Math.random();
    if (roll < 0.4) {
      if (Math.random() < 0.3) this.trendDir = -this.trendDir;
      this.phase = 'impulse';
      this.phaseLeft = 4 + randInt(4);
    } else if (roll < 0.6) {
      this.phase = 'exhaust';
      this.phaseLeft = 3 + randInt(2);
    } else {
      this.phase = 'range';
      this.phaseLeft = 5 + randInt(4);
    }
  }

  #emit() {
    const candle = this.nextCandle();
    this.candles.push(candle);
    if (this.candles.length > 200) this.candles.splice(0, this.candles.length - 200);
    this.onCandle(candle, this.candles);
  }

  start(speed = this.speed) {
    this.stop();
    this.speed = speed;
    this.intervalMs = Math.max(200, Math.round(900 / speed));
    this.timer = setInterval(() => this.#emit(), this.intervalMs);
  }

  stop() {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setSpeed(speed) {
    this.speed = speed;
    if (this.running) this.start(speed);
  }
}
