import type { MouseEventHandler, ReactNode } from "react";

const accountActionClass =
  "stockpilot-account-action flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium";

type AccountActionProps = { children: ReactNode } & (
  | { href: string; onClick?: never; disabled?: never }
  | { href?: never; onClick: MouseEventHandler<HTMLButtonElement>; disabled?: boolean }
);

export function StockPilotAccountAction(props: AccountActionProps) {
  return props.href !== undefined ? (
    <a className={accountActionClass} href={props.href}>{props.children}</a>
  ) : (
    <button className={accountActionClass} type="button" disabled={props.disabled} onClick={props.onClick}>
      {props.children}
    </button>
  );
}

export function StockPilotAccountIdentity({ name }: { name?: string | null }) {
  return (
    <div className="stockpilot-account-identity grid min-w-0 gap-0.5 border-b px-3 py-2.5">
      <span>연습 계정</span>
      <b>{name || "내 계정"}</b>
    </div>
  );
}

export function StockPilotPageHeading({ title }: { title: string }) {
  return (
    <div className="workspace-section-title flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
      <h1>{title}</h1>
      <span className="market-paper-label">모의투자</span>
    </div>
  );
}

const footerLinks = [
  { label: "고객지원·공지", href: "/support" },
  { label: "이용 가이드", href: "/guide" },
  { label: "개인정보처리방침", href: "/privacy" },
  { label: "이용약관", href: "/terms" },
] as const;

export function StockPilotFooter() {
  return (
    <footer className="stockpilot-shell-footer">
      <div className="stockpilot-footer-identity grid min-w-0 gap-1">
        <b>StockPilot</b>
        <p className="service-footer-note">KIS 시세로 연습하는 모의투자 서비스입니다. 실제 주문은 체결되지 않아요.</p>
      </div>
      <nav className="footer-links" aria-label="서비스 안내">
        <ul className="flex flex-wrap items-start gap-x-4 gap-y-1">
          {footerLinks.map(({ href, label }) => (
            <li key={href}><a href={href}>{label}</a></li>
          ))}
        </ul>
      </nav>
      <a className="stockpilot-logo-credit" href="https://www.logo.dev" target="_blank" rel="noreferrer">
        Logos provided by Logo.dev
      </a>
    </footer>
  );
}
