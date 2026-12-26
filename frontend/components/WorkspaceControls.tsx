"use client";
import { useEffect, useSyncExternalStore } from "react";
import { Moon, Sun, Rows3, PanelTop, Eye, EyeOff, Type } from "lucide-react";
const defaults = { dark: true, compact: false, privateMode: false, largeText: false };
type Display = typeof defaults;
const defaultSnapshot = JSON.stringify(defaults);
const storageKey = "stockpilot:display:v1";
let pending: Partial<Display> = {};

function parse(snapshot: string): Display {
  try {
    const value = JSON.parse(snapshot);
    if (typeof value?.dark !== "boolean") return defaults;
    return {
      dark: value.dark, compact: value.compact === true,
      privateMode: value.privateMode === true, largeText: value.largeText === true,
    };
  } catch {
    return defaults;
  }
}
function read() {
  let stored = defaults;
  try {
    stored = parse(localStorage.getItem(storageKey) || defaultSnapshot);
  } catch { /* Storage may be disabled. */ }
  return JSON.stringify({ ...stored, ...pending });
}
function subscribe(callback: () => void) {
  function sync(event: StorageEvent) {
    if (event.key !== null && event.key !== storageKey) return;
    if (event.newValue === null) pending = {};
    else {
      const before = parse(event.oldValue || defaultSnapshot);
      const after = parse(event.newValue);
      for (const key of Object.keys(pending) as (keyof Display)[]) {
        if (before[key] !== after[key]) delete pending[key];
      }
    }
    callback();
  }
  window.addEventListener("storage", sync);
  window.addEventListener("stockpilot:display", callback);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener("stockpilot:display", callback);
  };
}
export function useDisplay() {
  const snapshot = useSyncExternalStore(subscribe, read, () => defaultSnapshot);
  const { dark, largeText, compact, privateMode } = parse(snapshot);
  useEffect(() => {
    // Keep the pre-paint preferences until hydration reads the browser snapshot.
    if (snapshot !== read()) return;
    const root = document.documentElement.dataset;
    root.theme = dark ? "dark" : "light";
    root.density = compact ? "compact" : "comfortable";
    root.private = String(privateMode);
    root.text = largeText ? "large" : "standard";
  }, [snapshot, dark, compact, privateMode, largeText]);
  function save(change: Partial<Display>) {
    try {
      const latest = parse(localStorage.getItem(storageKey) || defaultSnapshot);
      localStorage.setItem(storageKey, JSON.stringify({ ...latest, ...pending, ...change }));
      pending = {};
    } catch {
      // A failed theme or font write must not freeze other tabs' privacy settings.
      pending = { ...pending, ...change };
    }
    window.dispatchEvent(new Event("stockpilot:display"));
  }
  return { dark, compact, privateMode, largeText, save };
}

export function ThemeShortcut() {
  const { dark, save } = useDisplay();
  const label = dark ? "밝은 화면으로 전환" : "어두운 화면으로 전환";
  return (
    <button className="theme-shortcut" type="button" title={label} aria-label={label}
      onClick={() => save({ dark: !dark })}>
      <Sun size={18} aria-hidden="true" />
      <Moon size={18} aria-hidden="true" />
    </button>
  );
}

export default function WorkspaceControls({ themeOnly = false, expanded = false }: { themeOnly?: boolean; expanded?: boolean } = {}) {
  const { dark, compact, privateMode, largeText, save } = useDisplay();
  return (
    <div className={expanded ? "workspace-controls display-options" : "workspace-controls"} role="group" aria-label="화면 설정">
      {expanded && <div className="theme-pair" role="group" aria-label="화면 색상">
        <button type="button" aria-pressed={!dark} onClick={() => save({ dark: false })}>
          <Sun size={18} aria-hidden="true" />라이트 모드
        </button>
        <button type="button" aria-pressed={dark} onClick={() => save({ dark: true })}>
          <Moon size={18} aria-hidden="true" />다크 모드
        </button>
      </div>}
      {!themeOnly && <button type="button" title="큰 글자" aria-label="큰 글자" aria-pressed={largeText}
        onClick={() => save({ largeText: !largeText })}>
        <Type size={18} aria-hidden="true" />
        {expanded && "큰 글자"}
      </button>}
      {!themeOnly ? <button
        type="button"
        title="금액 가리기"
        aria-label="금액 가리기"
        aria-pressed={privateMode}
        onClick={() => save({ privateMode: !privateMode })}
      >
        {privateMode ? <EyeOff size={18} /> : <Eye size={18} />}
        {expanded && "금액 가리기"}
      </button> : null}
      {!themeOnly ? <button
        type="button"
        title="촘촘한 목록"
        aria-label="촘촘한 목록"
        aria-pressed={compact}
        onClick={() => save({ compact: !compact })}
      >
        {compact ? <Rows3 size={18} /> : <PanelTop size={18} />}
        {expanded && "촘촘한 목록"}
      </button> : null}
      {!expanded && <button
        type="button"
        title={dark ? "밝은 화면으로 전환" : "어두운 화면으로 전환"}
        aria-label="다크 모드"
        aria-pressed={dark}
        onClick={() => save({ dark: !dark })}
      >
        {dark ? <Sun size={18} /> : <Moon size={18} />}
      </button>}
    </div>
  );
}
