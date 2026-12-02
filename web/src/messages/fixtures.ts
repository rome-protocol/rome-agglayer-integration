// A message as the API answers it, for the tests. Not shipped (nothing imports it but tests).
import type { MessageView } from "./api";

export const message = (over: Partial<MessageView> = {}): MessageView => ({
  id: "m-1", status: "ready_to_claim", needsAttention: false,
  source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" },
  sender: { networkId: 0, address: "0x5667b3700b4a021cc475157cbf3de2d756fae597", solanaWallet: false },
  receiver: "0x67326ebaf507ac3990e0206f094fee20f2eebc1c", value: "0", dataHash: `0x${"ab".repeat(32)}`, claimAfter: null,
  createdAt: "2026-11-21T21:28:16.442Z", updatedAt: "2026-11-21T21:30:13.777Z", ...over,
});
