import { beforeEach, describe, expect, it, vi } from "vitest";
import { chooseRome } from "../app/rome";
import { MAINNET_CHAINS, TESTNET_CHAINS } from "../app/networkFixtures";

const mocks = vi.hoisted(() => ({ loadChains: vi.fn(), walletLaneSigner: vi.fn(() => ({ signer: true })), guards: vi.fn(async () => false), fixes: vi.fn(async () => false) }));
vi.mock("../app/api", () => ({ loadChains: mocks.loadChains }));
vi.mock("./solana", () => ({ activeSolanaWallet: () => ({ wallet: {}, address: "SolWallet1111111111111111111111111111111111" }) }));
vi.mock("./signer", () => ({ walletLaneSigner: mocks.walletLaneSigner }));
vi.mock("./guards", () => ({ readWalletSwitches: async () => ({ guards: await mocks.guards(), fixes: await mocks.fixes() }) }));

const { buildLaneCtx } = await import("./solanaLane");

describe("the Solana lane takes its chain id and cluster from the chain list", () => {
  beforeEach(() => {
    mocks.loadChains.mockReset();
    mocks.walletLaneSigner.mockClear();
    vi.stubGlobal("window", { location: { origin: "https://app.example" } });
  });

  it("the testnet list: today's chain id, and the wallet signs for devnet", async () => {
    mocks.loadChains.mockResolvedValue(TESTNET_CHAINS);
    expect(await buildLaneCtx()).toMatchObject({ chainId: 200010 });
    expect(mocks.walletLaneSigner).toHaveBeenCalledWith(expect.anything(), expect.any(String), "solana:devnet", { guards: false });
  });

  it("a mainnet-like list: its chain id, and the wallet signs for mainnet", async () => {
    mocks.loadChains.mockResolvedValue(MAINNET_CHAINS);
    expect(await buildLaneCtx()).toMatchObject({ chainId: 7531 });
    expect(mocks.walletLaneSigner).toHaveBeenCalledWith(expect.anything(), expect.any(String), "solana:mainnet", { guards: false });
  });

  it("the proxy and the program are the chosen Rome chain's own, from the list: another chain on the list is signed for with its own", async () => {
    const two = [{ ...TESTNET_CHAINS[0]!, publicRpcUrl: "https://alpha.example/", romeEvmProgramId: "AlphaProgram" }, { ...MAINNET_CHAINS[0]!, networkId: 2, publicRpcUrl: "https://beta.example/", romeEvmProgramId: "BetaProgram" }, TESTNET_CHAINS[1]!];
    mocks.loadChains.mockResolvedValue(two);
    expect(await buildLaneCtx()).toMatchObject({ chainId: 200010, programId: "AlphaProgram", proxyUrl: "https://alpha.example/" });
    chooseRome(2);
    expect(await buildLaneCtx()).toMatchObject({ chainId: 7531, programId: "BetaProgram", proxyUrl: "https://beta.example/" });
    chooseRome(null);
  });

  it("the wallet-guards switch, read from the API, goes to the wallet's signer and into the context; off, the context says nothing of it", async () => {
    mocks.loadChains.mockResolvedValue(MAINNET_CHAINS);
    mocks.guards.mockResolvedValueOnce(true);
    expect(await buildLaneCtx()).toMatchObject({ walletGuards: true });
    expect(mocks.walletLaneSigner).toHaveBeenLastCalledWith(expect.anything(), expect.any(String), "solana:mainnet", { guards: true });
    expect(await buildLaneCtx()).not.toHaveProperty("walletGuards");
  });

  it("the wallet-fixes switch goes into the context only with the guards on too; off, or without the guards, the context says nothing of it", async () => {
    mocks.loadChains.mockResolvedValue(MAINNET_CHAINS);
    mocks.guards.mockResolvedValueOnce(true);
    mocks.fixes.mockResolvedValueOnce(true);
    expect(await buildLaneCtx()).toMatchObject({ walletGuards: true, walletFixes: true });
    mocks.fixes.mockResolvedValueOnce(true);
    expect(await buildLaneCtx()).not.toHaveProperty("walletFixes");
    mocks.guards.mockResolvedValueOnce(true);
    expect(await buildLaneCtx()).not.toHaveProperty("walletFixes");
  });

  it("a Rome chain whose entry names no proxy or program stops with the message, and signs nothing", async () => {
    mocks.loadChains.mockResolvedValue([{ ...TESTNET_CHAINS[0]!, romeEvmProgramId: null }]);
    await expect(buildLaneCtx()).rejects.toThrow(/Network details did not load/);
    expect(mocks.walletLaneSigner).not.toHaveBeenCalled();
  });

  it("a list without the facts stops with a message, and signs nothing", async () => {
    mocks.loadChains.mockResolvedValue([{ ...TESTNET_CHAINS[0], chainId: null, solana: null }]);
    await expect(buildLaneCtx()).rejects.toThrow(/Network details did not load/);
    expect(mocks.walletLaneSigner).not.toHaveBeenCalled();
  });
});
