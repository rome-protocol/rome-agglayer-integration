/** Whether this Solana wallet is the receiver a record names: the record holds only the receiver's Rome address, which the wallet's own address derives. */
export async function isReceiver(solanaWallet: string, receiver: string): Promise<boolean> {
  const { syntheticAddress } = await import("@rome-protocol/sdk");
  return syntheticAddress(solanaWallet).toLowerCase() === receiver.toLowerCase();
}
