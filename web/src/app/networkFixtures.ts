import type { ChainView } from "./api";
import type { SolanaNetwork } from "./network";

// What the API's chain list says of the testnet and of a mainnet-like deployment (test fixtures; the page has no network of its own).
export const TESTNET_SOLANA: SolanaNetwork = { cluster: "devnet", explorerUrl: "https://explorer.solana.com" };
export const MAINNET_SOLANA: SolanaNetwork = { cluster: "mainnet-beta", explorerUrl: "https://explorer.solana.com" };

const chain = (over: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...over });

export const TESTNET_CHAINS: ChainView[] = [
  chain({ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", chainId: 200010, publicRpcUrl: "https://rome-node.example/", romeEvmProgramId: "RomeEvmProgram11111111111111111111111111111", solana: TESTNET_SOLANA }),
  chain({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", chainId: 11155111, solana: null }),
];
export const MAINNET_CHAINS: ChainView[] = [
  chain({ networkId: 1, name: "Rome Rubicon", kind: "rome", nativeSymbol: "USDC", chainId: 7531, publicRpcUrl: "https://rubicon-node.example/", romeEvmProgramId: "RubiconEvmProgram111111111111111111111111111", solana: MAINNET_SOLANA }),
  chain({ networkId: 0, name: "Ethereum", kind: "ethereum", nativeSymbol: "ETH", chainId: 1, solana: null }),
];
