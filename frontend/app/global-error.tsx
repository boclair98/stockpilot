"use client";
import { isChunkLoadError } from "@/lib/error-recovery";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="ko">
      <body style={{ margin: 0, color: "#131c35", background: "linear-gradient(135deg, #edf0ff, #eefffb)", fontFamily: "system-ui, sans-serif" }}>
        <main style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: 16, boxSizing: "border-box" }}>
          <section style={{ width: "min(440px, 100%)", boxSizing: "border-box", padding: "clamp(18px, 5vw, 32px)", border: "1px solid #e5e9ed", borderRadius: 26, background: "#fff", textAlign: "center", boxShadow: "0 20px 60px rgba(25,31,40,.1)" }}>
            <div style={{ marginBottom: 20, color: "#4343bd", fontWeight: 800, fontSize: 18 }}>StockPilot · 모의투자</div>
            <h1 style={{ margin: "0 0 10px", fontSize: 24, wordBreak: "keep-all" }}>앱을 다시 불러올게요</h1>
            <p role="alert" style={{ margin: "0 0 22px", color: "#505d74", fontSize: 15, lineHeight: 1.7, wordBreak: "keep-all" }}>화면을 불러오지 못했어요. 다시 시도해 주세요. 주문을 보냈다면 매매 기록에서 처리 상태를 확인해 주세요.</p>
            <button type="button" onClick={() => isChunkLoadError(error) ? window.location.reload() : reset()} style={{ width: "100%", minHeight: 48, border: 0, borderRadius: 14, color: "#fff", background: "linear-gradient(110deg, #354cd9, #653bd2)", fontSize: 15, fontWeight: 800, cursor: "pointer" }}>다시 시도</button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- A root layout failure needs a full document navigation, not the failed router. */}
            <a href="/#decision-review" style={{display:"inline-block",marginTop:16,minHeight:44,color:"#3e56a8"}}>매매 기록 확인</a>
          </section>
        </main>
      </body>
    </html>
  );
}
