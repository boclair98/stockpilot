import type { StockHistoryPoint } from "./stock-chart";

export type Oscillator = "rsi" | "macd" | null;

// Seed each EMA with the first full simple mean, including the signal EMA
// which starts only when there are nine actual MACD observations.
function ema(period: number) {
  let count = 0, value = 0;
  return (next: number) => {
    count++;
    const weight = count <= period ? 1 / count : 2 / (period + 1);
    value += weight * (next - value);
    return count < period ? null : value;
  };
}

// History is identity-checked, date-sorted and deduplicated by parseStockHistory.
// Work forward over observations (not calendar days) before cropping the view.
function indicators(history: StockHistoryPoint[]) {
  const fast = ema(12), slow = ema(26), signalLine = ema(9);
  let gain = 0, loss = 0;
  return history.map(({ close, date, volume }, index) => {
    const previous = history[index - 1];
    // Compare adjacent observations before cropping. A missing volume is
    // neither zero nor a reason to skip back to an older trading date.
    const volumeChange = volume == null || previous?.volume == null ? null : volume - previous.volume;
    if (index) {
      const delta = close - previous.close;
      // Wilder's first 14 changes have equal weights, then smooth by 1/14.
      const divisor = Math.min(index, 14);
      gain += (Math.max(0, delta) - gain) / divisor;
      loss += (Math.max(0, -delta) - loss) / divisor;
    }
    const rsi = index < 14 || gain + loss === 0 ? null : 100 * (gain / (gain + loss));
    const short = fast(close), long = slow(close);
    const macd = short === null || long === null ? null : short - long;
    const signal = macd === null ? null : signalLine(macd);
    const histogram = macd === null || signal === null ? null : macd - signal;
    const window = history.slice(Math.max(0, index - 19), index + 1);
    const average = index < 19 ? null : close + window.reduce((sum, item) => sum + (item.close - close), 0) / 20;
    const spread = average === null ? 0 : 2 * Math.sqrt(window.reduce((sum, item) => sum + (item.close - average) ** 2, 0) / 20);
    return { date, count: index + 1, previousDate: previous?.date, volumeChange, rsi, macd, signal, histogram, average,
      upper: average === null ? null : average + spread, lower: average === null ? null : average - spread };
  });
}

/** Calendar whitespace is intentional: no invented close, candle or volume. */
export function explorerSeriesData(history: StockHistoryPoint[], days: number) {
  const points = history.slice(-days);
  if (!points.length) return null;
  const first = Date.parse(`${points[0].date}T00:00:00Z`), last = Date.parse(`${points.at(-1)!.date}T00:00:00Z`);
  const span = (last - first) / 86_400_000;
  if (!Number.isInteger(span) || span < 0 || span > 366) return null;
  const byDate = new Map(points.map(point => [point.date, point]));
  const calendar = Array.from({ length: span + 1 }, (_, index) => new Date(first + index * 86_400_000).toISOString().slice(0, 10));
  const readings = new Map(indicators(history).map(row => [row.date, row]));
  const series = (key: "average" | "upper" | "lower" | "rsi" | "macd" | "signal" | "histogram") =>
    calendar.map(time => {
      const value = readings.get(time)?.[key];
      return value == null ? { time } : { time, value };
    });
  const canCandle = points.every(point => point.candleValid);
  return {
    points, calendar, canCandle, readings,
    line: calendar.map(time => { const point = byDate.get(time); return point ? { time, value: point.close } : { time }; }),
    candles: calendar.map(time => { const point = byDate.get(time); return point?.candleValid ? { time, open: point.open!, high: point.high!, low: point.low!, close: point.close } : { time }; }),
    volume: calendar.map(time => { const point = byDate.get(time); return point?.volume !== null && point?.volume !== undefined ? { time, value: point.volume, up: point.close >= (point.open ?? point.close) } : { time }; }),
    average: series("average"), upper: series("upper"), lower: series("lower"),
    rsi: series("rsi"), macd: series("macd"), signal: series("signal"), histogram: series("histogram"),
  };
}

export function zoomExplorerRange(range: { from: number; to: number } | null, total: number, direction: "in" | "out" | "pan", selected = -1) {
  if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from || !Number.isInteger(total) || total < 2) return null;
  if (direction === "pan" && (selected < 0 || selected >= total || (selected >= range.from && selected <= range.to))) return null;
  // Logical indices include both endpoints. Pan at the current scale, even
  // after pinch-zooming further in than the button's minimum window.
  const span = range.to - range.from;
  const minimum = Math.min(span, total <= 7 ? 2 : 5);
  const width = Math.min(total - 1, direction === "pan" ? span : direction === "in" ? Math.max(minimum, span * .65) : span * 1.5);
  const center = selected >= 0 && selected < total ? selected : (range.to + range.from) / 2;
  const from = Math.max(0, Math.min(total - 1 - width, center - width / 2));
  return { from, to: from + width };
}
