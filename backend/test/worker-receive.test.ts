import { readFileSync } from "node:fs";
import { encodeAbiParameters, toFunctionSelector, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { CallReverted, type RouteReads } from "../src/routes/reader.js";
import * as abis from "../src/worker/abis.js";
import { createDestination } from "../src/worker/chain.js";
import { harness, ROME, transfer } from "./worker-helpers.js";

// With Receive on the worker never claims on Rome, the user does; with Receive off it claims as before, except the first
// claim of a token the bridge has never seen (the sender's); and it sets nothing up, ever.

const ON = { receiveEnabled: () => true };
const CLAIMED = `${ROME}/0/4`; // the harness's key for the transfer's deposit on Rome
const TOKEN = "0x00000000000000000000000000000000000000bb" as Hex;

describe("Receive on: the worker does not claim on Rome", () => {
  it("a settled deposit to Rome goes to ready_to_claim and no claim is sent, with the in switch on or off", async () => {
    for (const inbound of [true, false]) {
      const h = harness([transfer({ status: "settled" })], { ...ON, inboundEnabled: () => inbound });
      await h.worker.tick();
      await h.worker.tick();
      expect(h.sent, `inbound ${inbound}`).toHaveLength(0);
      expect(h.claimer.claim).not.toHaveBeenCalled();
      expect(h.rows[0]!.status).toBe("ready_to_claim");
      expect(h.calls.attention).toEqual([]);
    }
  });

  it("reads no proof and asks no foreign-token question for it; it reads only whether Rome's root covers the deposit", async () => {
    const h = harness([transfer({ status: "settled" })], ON);
    await h.worker.tick();
    expect(h.reads.claimProof).not.toHaveBeenCalled();
    expect(h.reads.injectedLeaf).toHaveBeenCalledTimes(1);
    expect(h.reads.injectedLeaf).toHaveBeenCalledWith({ networkId: ROME, leafIndex: 9 });
    expect(h.claimer.inFlight).not.toHaveBeenCalled();
  });

  it("a row that has not been claimed waits at ready_to_claim, with no failure, however many ticks pass", async () => {
    const h = harness([transfer({ status: "ready_to_claim" })], ON);
    for (let i = 0; i < 4; i++) {
      await h.worker.tick();
      h.clock.advance(60_000);
    }
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.calls.attention).toEqual([]);
  });

  it("an EVM wallet's own claim moves the record on: claimed, then received", async () => {
    const h = harness([transfer({ status: "settled" })], ON);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    h.claimed.add(CLAIMED); // the receiver claims from its own wallet
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("received");
    expect(Object.keys(h.rows[0]!.stages)).toEqual(expect.arrayContaining(["ready_to_claim", "claimed", "received"]));
  });

  it("a claim made by the user before the worker saw the deposit settle still moves a settled row on", async () => {
    const h = harness([transfer({ status: "settled" })], ON);
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("received");
  });

  describe("a Solana wallet", () => {
    const amount = 1000n;
    const solana = () => transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: amount.toString() });

    it("Receive in one transaction (claim and move together): the Rome account never shows the amount, so after a short wait the record reaches claimed and received", async () => {
      const h = harness([solana()], { ...ON, options: { receiveSettleMs: 30_000, idleMs: 0, waitIdleMs: 0 } });
      h.destination.romeBalance.mockResolvedValue(0n);
      h.claimed.add(CLAIMED);
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("ready_to_claim"); // a node can be behind right after a claim: not yet
      h.clock.advance(31_000);
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("received");
      expect(h.rows[0]!.stages.claimed).toBeDefined();
      expect(h.sent).toHaveLength(0);
    });

    it("a balance that was only late: once the amount shows the record is claimed, and it then follows the move", async () => {
      const h = harness([solana()], { ...ON, options: { receiveSettleMs: 30_000, idleMs: 0, waitIdleMs: 0 } });
      let held = 0n;
      h.destination.romeBalance.mockImplementation(async () => held);
      h.claimed.add(CLAIMED);
      await h.worker.tick();
      h.clock.advance(10_000);
      held = amount; // the claim's credit becomes visible
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("claimed");
      expect(h.rows[0]!.stages.claimed?.balance).toBe(amount.toString());
      held = 0n; // the move
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("received");
    });

    it("two approvals (the claim, then the move): claimed once the amount is in the Rome account, received after the move", async () => {
      const h = harness([solana()], { ...ON, options: { receiveSettleMs: 30_000, idleMs: 0, waitIdleMs: 0 } });
      let held = 0n;
      h.destination.romeBalance.mockImplementation(async () => held);
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("ready_to_claim");
      h.claimed.add(CLAIMED);
      held = amount;
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("claimed");
      held = 0n;
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("received");
      expect(h.sent).toHaveLength(0);
    });

    it("a claim seen without the amount is the worker's to settle: it is looked at again after the short wait, not the long one", async () => {
      const h = harness([solana()], { ...ON, options: { receiveSettleMs: 30_000, idleMs: 1_000, waitIdleMs: 60_000 } });
      h.destination.romeBalance.mockResolvedValue(0n);
      h.claimed.add(CLAIMED);
      await h.worker.tick();
      const reads = h.destination.romeBalance.mock.calls.length;
      h.clock.advance(1_000);
      await h.worker.tick();
      expect(h.destination.romeBalance.mock.calls.length).toBeGreaterThan(reads);
    });

    it("an unclaimed Solana row (the person's claim) waits the long time between looks", async () => {
      const h = harness([solana()], { ...ON, options: { receiveSettleMs: 30_000, idleMs: 1_000, waitIdleMs: 60_000 } });
      await h.worker.tick();
      const looks = h.destination.isClaimed.mock.calls.length;
      h.clock.advance(1_000);
      await h.worker.tick();
      expect(h.destination.isClaimed.mock.calls.length).toBe(looks);
      h.clock.advance(60_000);
      await h.worker.tick();
      expect(h.destination.isClaimed.mock.calls.length).toBeGreaterThan(looks);
    });

    it("an unclaimed Solana row is never taken for received, however long it waits", async () => {
      const h = harness([solana()], { ...ON, options: { receiveSettleMs: 1_000, idleMs: 0, waitIdleMs: 0 } });
      h.destination.romeBalance.mockResolvedValue(0n);
      for (let i = 0; i < 4; i++) {
        await h.worker.tick();
        h.clock.advance(60_000);
      }
      expect(h.rows[0]!.status).toBe("ready_to_claim");
    });

    it("a closed row leaves nothing in the worker's memory", async () => {
      const h = harness([solana()], { ...ON, options: { receiveSettleMs: 1_000, idleMs: 0, waitIdleMs: 0 } });
      h.destination.romeBalance.mockResolvedValue(0n);
      h.claimed.add(CLAIMED);
      await h.worker.tick();
      h.clock.advance(2_000);
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("received");
      expect(h.worker.tracked()).toEqual({ idle: 0, failing: 0, claims: 0, baselines: 0 });
    });
  });

  it("deposits to other chains are untouched: Ethereum still gets ready_to_claim, a chain that claims for the user still waits", async () => {
    const eth = harness([transfer({ status: "settled", direction: "out", originNetwork: ROME, destinationNetwork: 0 })], ON);
    await eth.worker.tick();
    expect(eth.rows[0]!.status).toBe("ready_to_claim");
    const other = harness([transfer({ status: "settled", originNetwork: ROME, destinationNetwork: 9 })], { ...ON, autoClaim: () => true });
    await other.worker.tick();
    expect(other.rows[0]!.status).toBe("settled");
  });
});

describe("Receive off: the worker claims as before", () => {
  it("claims a settled deposit to Rome (no switch given, and the switch off)", async () => {
    for (const over of [{}, { receiveEnabled: () => false }]) {
      const h = harness([transfer({ status: "settled" })], over);
      await h.worker.tick();
      expect(h.sent).toHaveLength(1);
      expect(h.rows[0]!.status).toBe("received");
    }
  });

  it("a row Receive moved to ready_to_claim is claimed by the worker once Receive is switched off again", async () => {
    let receive = true;
    const h = harness([transfer({ status: "settled" })], { receiveEnabled: () => receive });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    receive = false;
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows[0]!.status).toBe("received");
  });

  it("with the in switch off it still claims nothing", async () => {
    const h = harness([transfer({ status: "ready_to_claim" })], { receiveEnabled: () => false, inboundEnabled: () => false });
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });
});

describe("the first claim of a token the bridge has never seen is the sender's", () => {
  const unmapped = (answer: boolean | (() => boolean)) => ({ needsSendersFirstClaim: async () => (typeof answer === "function" ? answer() : answer) });
  const over = (answer: boolean | (() => boolean)) => {
    const h = harness([transfer({ status: "settled", tokenOriginNetwork: 0, tokenAddress: TOKEN })]);
    Object.assign(h.destination, unmapped(answer));
    return h;
  };

  it("the worker does not claim it, fetches no proof, and the row waits without a failure", async () => {
    const h = over(true);
    for (let i = 0; i < 3; i++) {
      await h.worker.tick();
      h.clock.advance(60_000);
    }
    expect(h.sent).toHaveLength(0);
    expect(h.reads.claimProof).not.toHaveBeenCalled();
    expect(h.rows[0]!.status).toBe("settled");
    expect(h.calls.attention).toEqual([]);
    expect(h.worker.tracked().failing).toBe(0);
  });

  it("when the sender claims, the record moves on as for any claim", async () => {
    const h = over(true);
    await h.worker.tick();
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("received");
  });

  it("a token the bridge already maps is claimed as before", async () => {
    const h = over(false);
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows[0]!.status).toBe("received");
  });

  it("is said once in the log, not on every visit", async () => {
    const h = over(true);
    for (let i = 0; i < 3; i++) {
      await h.worker.tick();
      h.clock.advance(60_000);
    }
    expect(h.logs.filter((l) => l.event === "first claim left to the sender")).toHaveLength(1);
  });
});

describe("the chain read behind it", () => {
  const BRIDGE = "0x00000000000000000000000000000000000000b1" as Hex;
  const PLACEHOLDER = "0x00000000000000000000000000000000000000e0" as Hex;
  const WRAPPED = "0x00000000000000000000000000000000000000d4" as Hex;
  const word = (type: "address" | "uint32", v: string | number) => encodeAbiParameters([{ type }], [v as never]);
  function destination(wrapped: Hex) {
    const calls: string[] = [];
    const reads: RouteReads = {
      async evmCall(_net, c) {
        const sel = c.data.slice(0, 10);
        calls.push(sel);
        if (sel === toFunctionSelector("gasTokenNetwork()")) return word("uint32", 0);
        if (sel === toFunctionSelector("gasTokenAddress()")) return word("address", PLACEHOLDER);
        if (sel === toFunctionSelector("getTokenWrappedAddress(uint32,address)")) return word("address", wrapped);
        if (sel === toFunctionSelector("WETHToken()")) return word("address", WRAPPED);
        throw new CallReverted("execution reverted");
      },
      solanaAccountExists: async () => false,
    };
    return { calls, d: createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE }) };
  }

  it("an ERC-20 from another chain with no wrapper on the bridge: the sender's", async () => {
    const { d } = destination(zeroAddress);
    expect(await d.needsSendersFirstClaim!(transfer({ tokenOriginNetwork: 0, tokenAddress: TOKEN }))).toBe(true);
  });

  it("a token the bridge has a wrapper for: not", async () => {
    const { d } = destination(WRAPPED);
    expect(await d.needsSendersFirstClaim!(transfer({ tokenOriginNetwork: 0, tokenAddress: TOKEN }))).toBe(false);
  });

  it("ETH, a token born on Rome and the gas placeholder: never the sender's, and no bridge read for the first two", async () => {
    const { d, calls } = destination(zeroAddress);
    expect(await d.needsSendersFirstClaim!(transfer({ tokenOriginNetwork: ROME, tokenAddress: TOKEN }))).toBe(false);
    expect(await d.needsSendersFirstClaim!(transfer({ tokenOriginNetwork: 0, tokenAddress: zeroAddress }))).toBe(false);
    expect(calls).toEqual([]); // ETH is the bridge's WETH and a Rome-born token is its own: nothing to ask
    expect(await d.needsSendersFirstClaim!(transfer({ tokenOriginNetwork: 0, tokenAddress: PLACEHOLDER }))).toBe(false);
  });
});

describe("the worker begins no setup (with SETUP_BY_SOLGATE on it names and finishes one, worker/finisher.ts)", () => {
  const read = (p: string) => readFileSync(new URL(`../src/worker/${p}`, import.meta.url), "utf8");

  it("the ABIs carry no begin or setup call and no cap read (the rent reads are views for the rent check): the calls it sends the factory are finish and, with the setup by Solgate on, metadata", () => {
    expect(Object.keys(abis)).not.toEqual(expect.arrayContaining(["FACTORY_BEGIN"]));
    expect(Object.keys(abis).filter((k) => /^FACTORY_/.test(k))).toEqual([]);
    const names = abis.workerFactoryAbi.map((i) => ("name" in i ? i.name : ""));
    for (const fn of ["begin", "beginFromSolana", "ownerSetup", "setup", "capRemaining"]) expect(names).not.toContain(fn);
    const writes = abis.workerFactoryAbi.flatMap((i) => (i.type === "function" && i.stateMutability !== "view" ? [i.name] : []));
    // The finish, and the name the setup by Solgate sends (SETUP_BY_SOLGATE); never a begin.
    expect(writes).toEqual(["finish", "metadata"]);
  });

  it("the entry point wires no setup and the hot key has no setup call", () => {
    const main = read("main.ts");
    expect(main).not.toMatch(/createForeignSetup|foreignSetup|hotKey\.setup|factoryHasMetadataStep/);
    expect(main).toMatch(/receiveEnabled: \(\) => config\.switches\.receive/);
    expect(read("claimer.ts")).not.toMatch(/assertSetup|setup\(/);
    // The finisher is wired by the entry point behind SETUP_BY_SOLGATE, never by the claim loop.
    expect(main).toMatch(/finishing = factory !== undefined && \(config\.switches\.setupBySolgate \|\| relaying\);/);
    expect(main).toMatch(/relaying = config\.switches\.solanaSetupRelay && !config\.switches\.setupBySolgate;/);
    expect(main).not.toMatch(/finishSolanaSetups|FINISH_SOLANA_SETUPS/);
    expect(main).toMatch(/setupBySolgate: config\.switches\.setupBySolgate/);
    expect(read("index.ts")).not.toMatch(/Finisher|\.finish\(|claimer\.finish/);
    expect(read("index.ts")).not.toMatch(/foreignSetup|ForeignSetup/);
  });
});
