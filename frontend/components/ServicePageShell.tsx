import PilotNavigation from "./PilotNavigation";
import PilotArt from "./PilotArt";
import Link from "next/link";
import type { ReactNode } from "react";

type Props = {
  scene: "profile" | "privacy" | "terms" | "deletion";
  title: string;
  description: string;
  children: ReactNode;
};

export default function ServicePageShell({ scene, title, description, children }: Props) {
  return (
    <main className="service-page">
      <PilotNavigation />
      <section className="service-page-hero pilot-hero">
        <div>
          <PilotArt scene={scene} />
          <p>{scene === "profile" || scene === "deletion" ? "내 계정" : "서비스 정책"}</p>
          <h1>{title}</h1>
          <span>{description}</span>
        </div>
      </section>
      <article className="service-document">{children}</article>
      <footer className="service-page-footer">
        <b>StockPilot</b><span>실제 시세 기반 가상투자 학습 서비스</span>
        <div><Link href="/guide">이용 가이드</Link><Link href="/privacy">개인정보처리방침</Link><Link href="/terms">이용약관</Link></div>
      </footer>
    </main>
  );
}
