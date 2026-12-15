import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PilotMark } from "./StockPilotShellParts";
import WorkspaceControls from "./WorkspaceControls";

const sections = [
  ["/guide", "이용 가이드"],
  ["/practice", "시세 연습"],
  ["/learn", "주식 학습"],
  ["/growth", "성장 허브"],
  ["/league", "수익률 리그"],
  ["/lounge", "라운지"],
  ["/pricing", "플랜"],
] as const;

export default function PilotNavigation({ current }: { current?: typeof sections[number][0] }) {
  return (
    <header className="pilot-nav">
      <Link href="/" className="pilot-brand" aria-label="StockPilot 시장 홈"><PilotMark />StockPilot</Link>
      <nav aria-label="학습과 커뮤니티">
        {sections.map(([href, label]) => (
          <Link key={href} href={href} prefetch={false} aria-current={href === current ? "page" : undefined}>
            {label}
          </Link>
        ))}
      </nav>
      <Link href="/#market-rankings" className="pilot-back" aria-label="시장으로 돌아가기">
        <ArrowLeft size={17} aria-hidden="true" />시장
      </Link>
      <WorkspaceControls />
    </header>
  );
}
