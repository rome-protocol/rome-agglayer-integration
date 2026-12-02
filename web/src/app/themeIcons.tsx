// The three icons of the Light / System / Dark choice, in the same line style as the page's other icons (24 x 24 boxes, round caps).
import type { ReactNode } from "react";

function Icon({ size, children }: { size: number; children: ReactNode }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}

export const SunIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}><circle cx="12" cy="12" r="4" /><path d="M12 3v2" /><path d="M12 19v2" /><path d="M3 12h2" /><path d="M19 12h2" /><path d="m5.6 5.6 1.4 1.4" /><path d="m17 17 1.4 1.4" /><path d="m5.6 18.4 1.4-1.4" /><path d="m17 7 1.4-1.4" /></Icon>
);
export const MonitorIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8" /><path d="M12 16v4" /></Icon>
);
export const MoonIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z" /></Icon>
);
