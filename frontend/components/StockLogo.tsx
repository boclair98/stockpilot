"use client";

/* eslint-disable @next/next/no-img-element */

import { useState, type CSSProperties } from "react";

type Brand = {
  src: string;
};

const simpleIcon = (slug: string, color?: string) =>
  `https://cdn.simpleicons.org/${slug}${color ? `/${color}` : ""}`;
const favicon = (domain: string) =>
  `https://www.google.com/s2/favicons?domain=${domain}&sz=128`;

const brands: Record<string, Brand> = {
  "005930": { src: simpleIcon("samsung", "1428A0") },
  "000660": { src: favicon("skhynix.com") },
  "373220": { src: simpleIcon("lg", "A50034") },
  "207940": { src: favicon("samsungbiologics.com") },
  "005380": { src: simpleIcon("hyundai", "002C5F") },
  "068270": { src: favicon("celltrion.com") },
  "105560": { src: favicon("kbfg.com") },
  "035420": { src: simpleIcon("naver", "03C75A") },
  "000270": { src: simpleIcon("kia", "05141F") },
  "329180": { src: favicon("hd-hhi.com") },
  NVDA: { src: simpleIcon("nvidia", "76B900") },
  MSFT: { src: favicon("microsoft.com") },
  AAPL: { src: simpleIcon("apple", "000000") },
  AMZN: { src: favicon("amazon.com") },
  GOOGL: { src: simpleIcon("google") },
  GOOG: { src: simpleIcon("google") },
  META: { src: simpleIcon("meta", "0866FF") },
  AVGO: { src: simpleIcon("broadcom", "E31837") },
  TSLA: { src: simpleIcon("tesla", "CC0000") },
  NFLX: { src: simpleIcon("netflix", "E50914") },
  COST: { src: favicon("costco.com") },
  AMD: { src: simpleIcon("amd", "000000") },
  INTC: { src: simpleIcon("intel", "0071C5") },
  ORCL: { src: simpleIcon("oracle", "F80000") },
  IBM: { src: simpleIcon("ibm", "052FAD") },
  PLTR: { src: simpleIcon("palantir", "101113") },
  CRM: { src: simpleIcon("salesforce", "00A1E0") },
  ADBE: { src: simpleIcon("adobe", "FF0000") },
  DIS: { src: simpleIcon("disney", "113CCF") },
  UBER: { src: simpleIcon("uber", "000000") },
  ABNB: { src: simpleIcon("airbnb", "FF5A5F") },
  SPOT: { src: simpleIcon("spotify", "1ED760") },
  NKE: { src: simpleIcon("nike", "111111") },
  V: { src: simpleIcon("visa", "1A1F71") },
  MA: { src: simpleIcon("mastercard") },
};

export default function StockLogo({
  symbol,
  name,
  color,
  logoUrl,
  large = false,
}: {
  symbol: string;
  name: string;
  color: string;
  logoUrl?: string | null;
  large?: boolean;
}) {
  const normalized = symbol.toUpperCase();
  const brand = brands[normalized];
  // Logo.dev rejects slash tickers such as BRK/B. Keep the share class intact
  // and skip only that image path, leaving alternate marks and initials usable.
  const unsupportedTicker = symbol.includes("/") &&
    /^https:\/\/img\.logo\.dev\/ticker\/[^/?#]+(?:%2f|\/)[^/?#]+/i.test(logoUrl ?? "");
  const sources = [
    ...new Set(
      [unsupportedTicker ? null : logoUrl, brand?.src].filter((source): source is string => Boolean(source)),
    ),
  ];
  const logoKey = `${normalized}:${logoUrl ?? ""}`;
  const [failureState, setFailureState] = useState<{
    key: string;
    sources: Set<string>;
  }>({ key: "", sources: new Set() });
  const failedSources = failureState.key === logoKey ? failureState.sources : new Set<string>();
  // Prefer the catalog's full-universe company mark. Curated marks are a
  // second attempt; every failed image advances to the next source, then to
  // a local monogram that never depends on a network request.
  const source = sources.find((candidate) => !failedSources.has(candidate)) ?? "";
  const [loadedImage, setLoadedImage] = useState("");
  const imageKey = source ? `${logoKey}:${source}` : "";
  const imageReady = Boolean(imageKey) && loadedImage === imageKey;
  const initial = name.trim().charAt(0) || normalized.charAt(0);

  return (
    <span
      className={`symbol-logo stock-symbol-mark${large ? " large" : ""}${imageReady ? " brand-logo" : ""}`}
      style={{ "--symbol-accent": color } as CSSProperties}
      title={`${name} 로고`}
    >
      <span className="stock-symbol-initial" aria-hidden="true">{initial}</span>
      {source ? (
        <img
          key={imageKey}
          src={source}
          alt={`${name} 로고`}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoadedImage(imageKey)}
          onError={() =>
            setFailureState((current) => {
              const nextSources =
                current.key === logoKey ? new Set(current.sources) : new Set<string>();
              nextSources.add(source);
              return { key: logoKey, sources: nextSources };
            })
          }
        />
      ) : null}
    </span>
  );
}
