"use client";

import { useEffect, useRef, useState } from "react";
import type { IChartApi, ISeriesApi, MouseEventParams, Time } from "lightweight-charts";
import { RefreshCw } from "lucide-react";
import { explorerSeriesData, zoomExplorerRange, type Oscillator } from "@/lib/chart-explorer";
import { chartPrice, type StockHistoryPoint, type StockChartMode } from "@/lib/stock-chart";

type Props = {
  points: StockHistoryPoint[]; days: number; mode: StockChartMode;
  prepared?: NonNullable<ReturnType<typeof explorerSeriesData>>;
  average: boolean; bands: boolean; oscillator: Oscillator;
  currency: "KRW" | "USD"; name: string; selectedDate: string; onInspect: (date: string) => void;
  zoom: { revision: number; action: "in" | "out" | "fit" };
};

export default function InteractiveChart(props: Props) {
  const host = useRef<HTMLDivElement>(null), chart = useRef<IChartApi | null>(null);
  const renderer = useRef<{
    draw: () => void;
    inspect: (date: string) => void;
    zoom: (action: Props["zoom"]["action"]) => void;
  } | null>(null);
  const latest = useRef(props), inspected = useRef("");
  const pointerActive = useRef(false);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { latest.current = props; });
  useEffect(() => {
    let disposed = false, resize: ResizeObserver | null = null, theme: MutationObserver | null = null;
    let inspectionFrame = 0;
    let onCrosshair: ((event: MouseEventParams<Time>) => void) | null = null;
    const node = host.current;
    if (!node) return;
    void import("lightweight-charts").then(lib => {
      if (disposed) return;
      const colors = () => {
        const css = getComputedStyle(node), read = (name: string) => css.getPropertyValue(name).trim();
        return { text: read("--ws-muted"), line: read("--ws-line"), up: read("--ws-up"), down: read("--ws-down"), brand: read("--ws-brand"), accent: read("--pilot-mint") };
      };
      const palette = colors();
      const api = lib.createChart(node, {
        autoSize: false, width: Math.max(1, node.clientWidth), height: Math.max(1, node.clientHeight),
        layout: { background: { type: lib.ColorType.Solid, color: "transparent" }, textColor: palette.text, fontSize: 12, fontFamily: getComputedStyle(node).fontFamily, attributionLogo: true },
        grid: { vertLines: { visible: false }, horzLines: { color: palette.line, style: lib.LineStyle.Dotted } },
        rightPriceScale: { borderVisible: false, minimumWidth: 68, entireTextOnly: true },
        timeScale: { borderVisible: false, rightOffset: 1, timeVisible: false, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true },
        crosshair: { mode: lib.CrosshairMode.Normal, vertLine: { color: palette.brand, labelBackgroundColor: "#5262db" }, horzLine: { color: palette.brand, labelVisible: node.clientWidth >= 400, labelBackgroundColor: "#5262db" } },
        handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true },
        localization: { locale: "ko-KR" },
      });
      chart.current = api;
      const clearInspection = () => {
        cancelAnimationFrame(inspectionFrame);
        inspectionFrame = 0;
        pointerActive.current = false;
        api.clearCrosshairPosition();
      };
      // The exact inspected price stays above the chart. Avoid a low-contrast
      // duplicate price badge on the bright Korean movement colors.
      const common = { priceLineVisible: false, lastValueVisible: false, priceFormat: { type: "custom" as const, minMove: .0001, formatter: (value: number) => chartPrice(value, latest.current.currency) } };
      const line = api.addSeries(lib.AreaSeries, { ...common, lineColor: palette.up, topColor: "rgba(207,53,83,.16)", bottomColor: "rgba(207,53,83,0)", lineWidth: 2 });
      const candles = api.addSeries(lib.CandlestickSeries, { ...common, upColor: palette.up, downColor: palette.down, borderVisible: false, wickUpColor: palette.up, wickDownColor: palette.down, visible: false });
      const average = api.addSeries(lib.LineSeries, { ...common, color: palette.brand, lineWidth: 1, lineStyle: lib.LineStyle.Dashed, lastValueVisible: false, visible: false });
      const volume = api.addSeries(lib.HistogramSeries, { priceFormat: { type: "custom", minMove: 1, formatter: (value: number) => `${value.toLocaleString("ko-KR", { maximumFractionDigits: 0 })}주` }, priceLineVisible: false, lastValueVisible: false }, 1);
      volume.priceScale().applyOptions({ scaleMargins: { top: .2, bottom: .16 }, tickMarkDensity: 1.5 });
      const sizePanes = () => {
        const [pricePane, volumePane, indicatorPane] = api.panes();
        // Leave room for a complete volume tick when rotating a short chart.
        const height = Math.max(1, node.clientHeight - api.timeScale().height());
        const volumeShare = Math.max(indicatorPane ? 1 / 7 : 1 / 5, Math.min(.35, 50 / height));
        const rest = 1 - volumeShare;
        pricePane.setStretchFactor(indicatorPane ? rest * 2 / 3 : rest);
        volumePane.setStretchFactor(volumeShare);
        indicatorPane?.setStretchFactor(rest / 3);
      };
      let bands: { upper: ISeriesApi<"Line">; lower: ISeriesApi<"Line"> } | null = null;
      let oscillator: { kind: "rsi"; line: ISeriesApi<"Line"> } | {
        kind: "macd"; line: ISeriesApi<"Line">; signal: ISeriesApi<"Line">; histogram: ISeriesApi<"Histogram">;
      } | null = null;
      let data: ReturnType<typeof explorerSeriesData> = null;
      let previous: Props | undefined;
      let p = palette;
      const showSelection = () => {
        const { selectedDate, mode } = latest.current;
        const point = data?.points.find(item => item.date === selectedDate);
        if (!data || !point) return;
        const range = api.timeScale().getVisibleLogicalRange(), index = data.calendar.indexOf(selectedDate);
        if (!range || index < range.from - .5 || index > range.to + .5) return;
        api.setCrosshairPosition(point.close, selectedDate, mode === "candle" && data.canCandle ? candles : line);
      };
      // The library applies range and pane changes on its next paint. Restore
      // the inspected value against the new axes, never stale screen pixels.
      const restoreSelection = () => {
        cancelAnimationFrame(inspectionFrame);
        inspectionFrame = requestAnimationFrame(() => {
          inspectionFrame = 0;
          if (!disposed && !pointerActive.current && inspected.current) showSelection();
        });
      };
      const draw = (themeChanged = false) => {
        const current = latest.current;
        const fit = previous?.points !== current.points || previous.days !== current.days;
        const oscillatorChanged = previous?.oscillator !== current.oscillator;
        if (previous) clearInspection();
        if (fit) data = current.prepared ?? explorerSeriesData(current.points, current.days);
        if (!data) return;
        if (fit || themeChanged || previous?.mode !== current.mode) {
          const positive = data.points.at(-1)!.close >= data.points[0].close;
          line.applyOptions({ visible: current.mode !== "candle" || !data.canCandle, lineColor: positive ? p.up : p.down, topColor: positive ? "rgba(207,53,83,.16)" : "rgba(39,99,206,.16)", bottomColor: "rgba(0,0,0,0)" });
          candles.applyOptions({ visible: current.mode === "candle" && data.canCandle, upColor: p.up, downColor: p.down, wickUpColor: p.up, wickDownColor: p.down });
        }
        if (!previous || themeChanged || previous.average !== current.average || previous.bands !== current.bands) {
          average.applyOptions({ visible: current.average || current.bands, color: p.brand });
        }
        if (fit) {
          line.setData(data.line); candles.setData(data.candles); average.setData(data.average);
        }
        if (fit || themeChanged) {
          volume.setData(data.volume.map(point => "value" in point ? { time: point.time, value: point.value!, color: point.up ? p.up + "70" : p.down + "70" } : { time: point.time }));
        }
        if (current.bands && (!bands || fit || themeChanged)) {
          bands ??= {
            upper: api.addSeries(lib.LineSeries, { ...common, lineWidth: 1 }),
            lower: api.addSeries(lib.LineSeries, { ...common, lineWidth: 1 }),
          };
          for (const side of ["upper", "lower"] as const) {
            bands[side].applyOptions({ color: p.accent });
            if (fit || !previous?.bands) bands[side].setData(data[side]);
          }
        } else if (!current.bands && bands) {
          api.removeSeries(bands.upper); api.removeSeries(bands.lower); bands = null;
        }
        // A single auxiliary pane keeps price and volume legible in landscape.
        if (oscillator && oscillator.kind !== current.oscillator) {
          if (oscillator.kind === "macd") {
            api.removeSeries(oscillator.histogram); api.removeSeries(oscillator.signal);
          }
          api.removeSeries(oscillator.line);
          oscillator = null;
        }
        if (current.oscillator === "rsi") {
          oscillator ??= { kind: "rsi", line: api.addSeries(lib.LineSeries, {
            priceLineVisible: false, lastValueVisible: false, lineWidth: 2,
            priceFormat: { type: "price", precision: 2, minMove: .01 },
            autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
          }, 2) };
        } else if (current.oscillator === "macd") {
          oscillator ??= {
            kind: "macd",
            histogram: api.addSeries(lib.HistogramSeries, common, 2),
            line: api.addSeries(lib.LineSeries, { ...common, lineWidth: 2 }, 2),
            signal: api.addSeries(lib.LineSeries, { ...common, lineWidth: 2, lineStyle: lib.LineStyle.Dashed }, 2),
          };
        }
        if (oscillator && (fit || oscillatorChanged || themeChanged)) {
          oscillator.line.applyOptions({ color: p.brand });
          if (fit || oscillatorChanged) oscillator.line.setData(data[oscillator.kind]);
          if (oscillator.kind === "macd") {
            oscillator.signal.applyOptions({ color: p.accent });
            oscillator.histogram.applyOptions({ color: p.text + "80" });
            if (fit || oscillatorChanged) {
              oscillator.signal.setData(data.signal);
              oscillator.histogram.setData(data.histogram);
            }
          }
        }
        if (!previous || oscillatorChanged) sizePanes();
        if (fit) {
          api.timeScale().fitContent();
          if (previous || current.selectedDate !== data.points.at(-1)?.date) inspected.current = current.selectedDate;
        }
        previous = current;
        if (inspected.current) restoreSelection();
      };
      renderer.current = {
        draw,
        zoom(action) {
          if (!data) return;
          clearInspection();
          const scale = api.timeScale();
          if (action === "fit") {
            scale.fitContent();
            for (const pane of api.panes()) pane.priceScale("right").setAutoScale(true);
          } else {
            const range = zoomExplorerRange(scale.getVisibleLogicalRange(), data.calendar.length, action,
              data.calendar.indexOf(latest.current.selectedDate));
            if (range) scale.setVisibleLogicalRange(range);
          }
          inspected.current = latest.current.selectedDate;
          restoreSelection();
        },
        inspect(date) {
          if (!data || inspected.current === date) return;
          clearInspection();
          inspected.current = date;
          // Follow the date slider beyond the visible window without zooming out.
          const scale = api.timeScale();
          const range = zoomExplorerRange(scale.getVisibleLogicalRange(), data.calendar.length, "pan", data.calendar.indexOf(date));
          if (range) scale.setVisibleLogicalRange(range);
          restoreSelection();
        },
      };
      draw();
      // Keep the chart instance/inspection stable across mode and theme changes.
      onCrosshair = event => {
        // Repainting or panning to a keyboard selection also fires this event
        // for the old screen coordinates. Only pointer input selects a date.
        if (!event.sourceEvent) return;
        if (!pointerActive.current) {
          // WebKit can move the canvas cursor on a synthetic mouseenter even
          // when the slider hasn't moved. Restore its date and price together.
          if (!inspectionFrame) showSelection();
          return;
        }
        const time = event.time;
        const date = typeof time === "string" ? time : time && typeof time === "object" ? `${time.year}-${String(time.month).padStart(2,"0")}-${String(time.day).padStart(2,"0")}` : "";
        if (date && date !== inspected.current && data?.points.some(point => point.date === date)) { inspected.current = date; latest.current.onInspect(date); }
      };
      api.subscribeCrosshairMove(onCrosshair);
      resize = new ResizeObserver(() => {
        if (disposed) return;
        // A crosshair is stored in pixel coordinates; rotation invalidates it.
        clearInspection();
        api.applyOptions({ crosshair: { horzLine: { labelVisible: node.clientWidth >= 400 } } });
        api.resize(Math.max(1, node.clientWidth), Math.max(1, node.clientHeight));
        sizePanes();
        if (inspected.current) restoreSelection();
      });
      resize.observe(node);
      theme = new MutationObserver(() => {
        p = colors();
        api.applyOptions({ layout: { textColor: p.text }, grid: { horzLines: { color: p.line } } });
        draw(true);
      });
      theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      setState("ready");
    }).catch(() => { if (!disposed) setState("error"); });
    return () => {
      disposed = true; cancelAnimationFrame(inspectionFrame); resize?.disconnect(); theme?.disconnect();
      if (chart.current && onCrosshair) chart.current.unsubscribeCrosshairMove(onCrosshair);
      chart.current?.remove(); chart.current = null; renderer.current = null;
    };
  }, [attempt]);
  useEffect(() => {
    renderer.current?.draw();
  }, [props.points, props.days, props.mode, props.average, props.bands, props.oscillator]);
  useEffect(() => { renderer.current?.zoom(props.zoom.action); }, [props.zoom]);
  useEffect(() => { renderer.current?.inspect(props.selectedDate); }, [props.selectedDate]);
  return <div className="interactive-chart-area">
    <div className="interactive-chart-host" ref={host} role="img" aria-label={`${props.name} 확대 차트. 날짜 조절과 표는 기본 차트에서도 이용할 수 있어요.`}
      onPointerDownCapture={() => { pointerActive.current = true; }}
      onPointerMoveCapture={event => {
        // WebKit also dispatches mouse moves for stationary pointers on reflow.
        if (event.movementX || event.movementY || event.buttons) pointerActive.current = true;
      }}
      onPointerLeave={() => { pointerActive.current = false; }}/>
    {state === "loading" ? <div className="interactive-chart-status" role="status"><RefreshCw className="spin" size={20}/>차트를 준비하고 있어요.</div> : state === "error" ? <div className="interactive-chart-status" role="alert"><p>확대 차트를 불러오지 못했어요. 창을 닫아 기본 차트와 표를 이용할 수 있어요.</p><button type="button" onClick={() => { setState("loading"); setAttempt(value => value + 1); }}>다시 불러오기</button></div> : null}
  </div>;
}
