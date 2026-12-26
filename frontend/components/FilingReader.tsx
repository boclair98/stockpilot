"use client";

import { ArrowUpRight, FileText } from "lucide-react";
import { useRef, useState } from "react";

export type Filing = { receiptNo: string; title: string; date: string; submitter?: string | null; url: string; };
type Props = { market: "KR" | "US"; filings: Filing[] };
const forms: Record<string, string> = { "10-K": "연차보고서", "10-Q": "분기보고서", "8-K": "주요 사항 보고서", "20-F": "해외 기업 연차보고서", "40-F": "캐나다 기업 연차보고서", "6-K": "해외 기업 보고서" };

function identify(row: Filing, market: Props["market"]) {
  const form = market === "US" ? row.title.split(" · ")[0].trim() : "";
  const amendment = market === "US" ? /\/A$/.test(form) : /^\s*\[(?:기재정정|첨부정정|첨부추가정정|정정)\]/.test(row.title);
  return { amendment, caption: forms[form.replace(/\/A$/, "")] || null };
}

function sourceHref(row: Filing, market: Props["market"]) {
  try {
    const url = new URL(row.url);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (market === "KR") return url.hostname === "dart.fss.or.kr" && url.pathname === "/dsaf001/main.do" && /^\d{14}$/.test(row.receiptNo) && url.searchParams.get("rcpNo") === row.receiptNo ? url.href : null;
    const parts = url.pathname.split("/");
    return url.hostname === "www.sec.gov" && url.pathname.startsWith("/Archives/edgar/data/") && /^\d{10}-\d{2}-\d{6}$/.test(row.receiptNo) && /^\d+$/.test(parts[4]) && parts[5] === row.receiptNo.replaceAll("-", "") && Boolean(parts[6]) ? url.href : null;
  } catch { return null; }
}

function filingDate(value: string) {
  if (!/^\d{8}$/.test(value)) return null;
  const iso = value.slice(0,4) + "-" + value.slice(4,6) + "-" + value.slice(6);
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === iso ? iso : null;
}

export default function FilingReader({ market, filings }: Props) {
  const [onlyAmended, setOnlyAmended] = useState(false);
  const allFilter = useRef<HTMLButtonElement>(null);
  const source = market === "KR" ? "DART" : "SEC EDGAR";
  const shown = onlyAmended ? filings.filter(row => identify(row, market).amendment) : filings;
  return <section className="filing-reader" aria-label="최근 공시">
    <header className="filing-reader__head">
      <div><p className="filing-reader__source"><FileText size={15} aria-hidden="true" />{market === "KR" ? "금융감독원 DART" : "미국 SEC EDGAR"}</p>
        <h3>최근 공시</h3><p className="filing-reader__intro">{market === "KR" ? "최근 1년 내 제출 문서" : "연차·분기·주요 사항 등 기업 제출 문서"}</p></div>
      {filings.length > 0 && <div className="filing-reader__filters" role="group" aria-label="불러온 공시 필터">
        <button ref={allFilter} type="button" aria-pressed={!onlyAmended} onClick={() => setOnlyAmended(false)}>전체</button>
        <button type="button" aria-pressed={onlyAmended} onClick={() => setOnlyAmended(true)}>정정</button>
      </div>}
    </header>
    {filings.length > 0 && <p className="filing-reader__count" role="status">불러온 {filings.length}건 중 {shown.length}건 표시</p>}
    {shown.length > 0 && <div className="filing-reader__columns" aria-hidden="true"><span>제출일</span><span>문서명</span><span>공식 원문</span></div>}
    {shown.length ? <ul className="filing-reader__list">{shown.map(row => {
      const meta = identify(row, market);
      const date = filingDate(row.date);
      const href = sourceHref(row, market);
      const title = market === "US" ? row.title.replace(/^(.+?)\s+·\s+\1$/i, "$1") : row.title;
      return <li key={row.receiptNo}>
        <span className="filing-reader__date"><span className="filing-reader__date-label">제출일 </span>{date ? <time dateTime={date}>{date.replaceAll("-", ".")}</time> : "날짜 미확인"}</span>
        <div className="filing-reader__copy"><strong>{title}</strong>
          <div className="filing-reader__meta">{meta.amendment && <span className="filing-reader__amend">정정</span>}{meta.caption && <span>{meta.caption}</span>}{market === "KR" && row.submitter && <span>제출인 {row.submitter}</span>}</div>
        </div>
        {href ? <a href={href} target="_blank" rel="noopener noreferrer" aria-label={title + " · " + source + " 원문 새 창에서 열기"}>{source} 원문 <ArrowUpRight size={15} aria-hidden="true" /></a> : <span className="filing-reader__unknown">원문 주소 미확인</span>}
      </li>;
    })}</ul> : <div className="filing-reader__empty">
      <strong>{onlyAmended ? "불러온 문서 중 정정 공시가 없어요" : "이번 조회에서 확인된 공시가 없어요"}</strong>
      {onlyAmended && <button type="button" onClick={() => { setOnlyAmended(false); allFilter.current?.focus(); }}>전체 공시 보기</button>}
    </div>}
  </section>;
}
