import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { doctor } from "../src/doctor.js";
import { loadParts, serve } from "../src/mcp.js";

async function connect(load: Parameters<typeof serve>[1], env: Record<string, string>) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await serve(a, load, env);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

describe("MCP start-up (U2)", () => {
  it("answers initialize and tools/list with the full tool set when everything loads", async () => {
    const client = await connect(loadParts, {});
    const { TOOLS } = await import("../src/tools/registry.js");
    expect((await client.listTools()).tools).toHaveLength(TOOLS.length);
    await client.close();
  });

  it("still answers initialize when loading fails, says why, and logs the cause to the plugin data dir", async () => {
    const data = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-boot-"));
    const client = await connect(async () => { throw new Error("bundle is broken"); }, { CLAUDE_PLUGIN_DATA: data });
    const log = path.join(data, "server.log");
    expect(client.getServerVersion()?.name).toBe("chiron");
    expect(client.getInstructions()).toContain("bundle is broken");
    expect(client.getInstructions()).toContain(log);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["chiron_startup_error"]);
    const r: any = await client.callTool({ name: "chiron_startup_error", arguments: {} });
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0].text).error).toMatchObject({ code: "STARTUP_FAILED", message: expect.stringContaining("bundle is broken") });
    expect(await fs.readFile(log, "utf8")).toMatch(/^\d{4}-\d\d-\d\dT.* start-up failed: Error: bundle is broken/);
    await client.close();
  });

  it("falls back to PLUGIN_DATA, then the config dir, for the log", async () => {
    for (const key of ["PLUGIN_DATA", "CHIRON_CONFIG_DIR"]) {
      const data = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-boot-"));
      const client = await connect(async () => { throw new Error("x"); }, { [key]: path.join(data, "nested") });
      expect(await fs.readFile(path.join(data, "nested", "server.log"), "utf8"), key).toContain("start-up failed");
      await client.close();
    }
  });

  it("doctor shows the last logged start-up problem, and passes when nothing is logged", async () => {
    const data = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-boot-"));
    const env = { CLAUDE_PLUGIN_DATA: data };
    const rt = { env, configDir: data, clock: { now: () => new Date() } } as unknown as Parameters<typeof doctor>[0];
    const check = async () => (await doctor(rt, { pluginRoot: data })).checks.find((c: { name: string }) => c.name === "server_log");
    expect(await check()).toMatchObject({ status: "pass" });
    const client = await connect(async () => { throw new Error("zod missing"); }, env);
    await client.close();
    expect(await check()).toMatchObject({ status: "warn", detail: expect.stringContaining("zod missing") });
  });
});
