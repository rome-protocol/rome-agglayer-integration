import { afterEach, describe, expect, it } from "vitest";
import { paced, romePacing } from "./romePacing";

const saved = { ...romePacing };
afterEach(() => { Object.assign(romePacing, saved); });
const tooMany = (waitMs?: number) => Object.assign(new Error("429"), { tooMany: true, waitMs });

describe("asking the API about many tokens", () => {
  it("holds an ask back once the budget for the window is used, then lets it go", async () => {
    Object.assign(romePacing, { max: 3, windowMs: 200, waitMs: 10 });
    const at: number[] = [];
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 5 }, () => paced(async () => { at.push(Date.now() - t0); })));
    expect(at.filter((t) => t < 150)).toHaveLength(3);
    expect(Math.max(...at)).toBeGreaterThanOrEqual(190);
  });
  it("asks again after the wait when the API says too many requests, and gives the answer", async () => {
    Object.assign(romePacing, { max: 50, windowMs: 1000, waitMs: 10 });
    let n = 0;
    expect(await paced(async () => { n += 1; if (n < 3) throw tooMany(n === 1 ? 5 : undefined); return "yes"; })).toBe("yes");
    expect(n).toBe(3);
  });
  it("throws the refusal when the API keeps refusing, and any other error at once", async () => {
    Object.assign(romePacing, { max: 50, windowMs: 1000, waitMs: 1 });
    let n = 0;
    await expect(paced(async () => { n += 1; throw tooMany(); }, 3)).rejects.toMatchObject({ tooMany: true });
    expect(n).toBe(3);
    let m = 0;
    await expect(paced(async () => { m += 1; throw new Error("down"); })).rejects.toThrow("down");
    expect(m).toBe(1);
  });
});
