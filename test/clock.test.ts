import { describe, expect, it } from "vitest";
import { shiftedClock } from "../src/core/clock.js";
import { doctor } from "../src/doctor.js";
import { harness } from "./helpers/harness.js";

describe("simulated clock (CHIRON_NOW)", () => {
  it("starts at the given time, runs at real speed, and rejects a bad value", () => {
    let real = 1_000;
    const c = shiftedClock("2026-03-01T09:00:00Z", () => real);
    expect(c.now().toISOString()).toBe("2026-03-01T09:00:00.000Z");
    real += 5_000;
    expect(c.now().toISOString()).toBe("2026-03-01T09:00:05.000Z");
    expect(c.simulated).toBe("2026-03-01T09:00:00.000Z");
    expect(() => shiftedClock("tomorrow")).toThrow(/CHIRON_NOW/);
  });

  it("is reported by project status and doctor", async () => {
    const h = await harness();
    expect((await h.data("chiron_project_status", {})).simulated_clock).toBeUndefined();
    h.rt.clock = shiftedClock("2026-03-01T09:00:00Z");
    expect((await h.data("chiron_project_status", {})).simulated_clock.started_at).toBe("2026-03-01T09:00:00.000Z");
    const checks = (await doctor(h.rt, { pluginRoot: h.dir, project: { project_root: h.dir } })).checks;
    expect(checks.find((c: { name: string }) => c.name === "clock")).toMatchObject({ status: "warn" });
  });
});
