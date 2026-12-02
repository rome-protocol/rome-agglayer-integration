// The design's line icons, as it draws them (24 x 24 boxes, round caps).
import type { ReactNode } from "react";

function Icon({ size, width = 1.6, fill = "none", children }: { size: number; width?: number; fill?: string; children: ReactNode }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}

export const ClockIcon = ({ size = 18 }: { size?: number }) => <Icon size={size}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Icon>;
export const WalletIcon = ({ size = 15 }: { size?: number }) => <Icon size={size}><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M16 12h2" /><path d="M3 9h14a2 2 0 0 0 2-2V6" /></Icon>;
export const AddWalletIcon = ({ size = 15 }: { size?: number }) => <Icon size={size}><path d="M19 12v6a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h8" /><path d="M16 14h3" /><path d="M18 3v6" /><path d="M15 6h6" /></Icon>;
export const ChevronDown = ({ size = 12 }: { size?: number }) => <Icon size={size} width={2}><path d="m6 9 6 6 6-6" /></Icon>;
export const ChevronUp = ({ size = 11 }: { size?: number }) => <Icon size={size} width={2}><path d="m18 15-6-6-6 6" /></Icon>;
export const SwapIcon = ({ size = 16 }: { size?: number }) => <Icon size={size} width={1.8}><path d="M7 4v16" /><path d="m3 8 4-4 4 4" /><path d="M17 20V4" /><path d="m21 16-4 4-4-4" /></Icon>;
export const SearchIcon = ({ size = 15 }: { size?: number }) => <Icon size={size} width={1.8}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Icon>;
export const ImageIcon = ({ size = 18 }: { size?: number }) => <Icon size={size}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m21 16-5-5-8 9" /></Icon>;
export const CloseIcon = ({ size = 14 }: { size?: number }) => <Icon size={size} width={2}><path d="M6 6l12 12" /><path d="M18 6 6 18" /></Icon>;
export const CopyIcon = ({ size = 15 }: { size?: number }) => <Icon size={size}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></Icon>;
export const OutIcon = ({ size = 15 }: { size?: number }) => <Icon size={size}><path d="M14 4h6v6" /><path d="M20 4 10 14" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" /></Icon>;
export const ChangeIcon = ({ size = 15 }: { size?: number }) => <Icon size={size}><path d="M4 7h13l-3-3" /><path d="M20 17H7l3 3" /></Icon>;
export const DisconnectIcon = ({ size = 15 }: { size?: number }) => <Icon size={size}><path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4" /><path d="M10 17l-5-5 5-5" /><path d="M5 12h11" /></Icon>;
export const CheckIcon = ({ size = 10 }: { size?: number }) => <Icon size={size} width={3}><path d="m5 12 5 5 9-10" /></Icon>;
export const InfoIcon = ({ size = 13 }: { size?: number }) => <Icon size={size} width={1.8}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></Icon>;
export const WarnIcon = ({ size = 18 }: { size?: number }) => <Icon size={size} width={1.8}><path d="M12 3.5 2.8 19.5h18.4z" /><path d="M12 10v4.5" /><path d="M12 17.2h.01" /></Icon>;
export const StarIcon = ({ size = 16, filled = false }: { size?: number; filled?: boolean }) => <Icon size={size} width={1.7} fill={filled ? "currentColor" : "none"}><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z" /></Icon>;
export const BellIcon = ({ size = 16 }: { size?: number }) => <Icon size={size} width={1.7}><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" /><path d="M10 21h4" /></Icon>;
export const TokensIcon = ({ size = 15 }: { size?: number }) => <Icon size={size} width={1.7}><circle cx="9" cy="9" r="5" /><path d="M13.5 13.5A5 5 0 1 0 19 19a5 5 0 0 0-5.5-5.5z" /></Icon>;
export const MessageIcon = ({ size = 15 }: { size?: number }) => <Icon size={size} width={1.7}><path d="M5 6h14v9H10l-4 3v-3H5z" /></Icon>;
export const PlusIcon = ({ size = 15 }: { size?: number }) => <Icon size={size} width={2}><path d="M12 5v14M5 12h14" /></Icon>;
