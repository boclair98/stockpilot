"use client";
import { usePathname } from "next/navigation";
import WorkspaceControls from "./WorkspaceControls";
export default function GlobalDisplayControls() {
  const path = usePathname();
  return ["/", "/stocks", "/guide", "/practice", "/compare", "/notifications", "/account-tools", "/support", "/operations/personal", "/operations/workers"].includes(path.replace(/\/$/, "") || "/") ? null : (
    <div className="global-display-controls">
      <WorkspaceControls />
    </div>
  );
}
