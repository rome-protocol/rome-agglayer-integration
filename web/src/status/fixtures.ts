// Records for the tests and the screenshots: one transfer in any status, and a list of them. Not shipped (nothing imports it but tests).
import type { TransferStatus, TransferView } from "../app/api";
import type { HistoryState } from "../history/list";
import type { PanelState } from "./usePanel";

const ORDER: TransferStatus[] = ["sent", "certified", "settled", "ready_to_claim", "claimed", "in_rome_account", "received"];

export function transfer(status: TransferStatus, over: Partial<TransferView> = {}): TransferView {
  return {
    id: `t-${status}`, status, direction: "out", source: { networkId: 1, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" },
    token: { symbol: "wSOL", decimals: 9 }, amount: "1500000000", recipient: "0xaa", createdAt: "2026-10-30T08:00:00Z", updatedAt: "2026-10-30T08:05:00Z",
    stages: ORDER.slice(0, ORDER.indexOf(status) + 1).map((s, i) => ({ status: s, txHash: `0x${i}`, at: `2026-10-30T08:0${i}:00Z`, explorerUrl: `https://explorer.example/tx/0x${i}` })), ...over,
  };
}

export const followed = (status: TransferStatus, over: Partial<TransferView> = {}): PanelState => ({ id: `t-${status}`, transfer: transfer(status, over), problem: null });

export const listed = (statuses: TransferStatus[], over: Partial<TransferView> = {}): HistoryState => ({
  kind: "ready", partial: false,
  transfers: statuses.map((s, i) => transfer(s, { id: `row-${i}`, createdAt: `2026-10-30T0${9 - i}:00:00Z`, ...over })),
});
