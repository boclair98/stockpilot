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
      <div className="pilot-gem"><Icon strokeWidth={1.8} /></div>
    </div>
  );
}
