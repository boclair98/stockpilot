import {
  BellRing, BookOpen, ChartNoAxesCombined, Compass, Crown, FileText, Headphones,
  Layers, LockKeyhole, MessagesSquare, ShieldCheck, Trophy, UserRound, Wallet,
} from "lucide-react";

const symbols = {
  account: Wallet, notifications: BellRing, support: Headphones, operations: LockKeyhole,
  guide: Compass, learn: BookOpen, growth: ChartNoAxesCombined, league: Trophy,
  lounge: MessagesSquare, pricing: Crown, compare: Layers, profile: UserRound,
  privacy: ShieldCheck, terms: FileText, deletion: LockKeyhole,
};

export type PilotScene = keyof typeof symbols;

export default function PilotArt({ scene }: { scene: PilotScene }) {
  const Icon = symbols[scene];
  return (
    <div className="pilot-art" data-scene={scene} aria-hidden="true">
      <div className="pilot-orbit" />
      <div className="pilot-gem"><Icon strokeWidth={1.8} /></div>
      <svg viewBox="0 0 160 128" fill="currentColor">
        <path d="M30 22Q31 33 42 34Q31 35 30 46Q29 35 18 34Q29 33 30 22M133 72Q134 80 142 81Q134 82 133 90Q132 82 124 81Q132 80 133 72" />
        <circle cx="139" cy="23" r="3" /><circle cx="47" cy="109" r="2" />
      </svg>
    </div>
  );
}
