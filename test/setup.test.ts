import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AGENTS_BLOCK, agentsMd } from "../src/setup.js";

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-setup-")); });
const file = () => path.join(dir, "AGENTS.md");
const text = () => fs.readFile(file(), "utf8");

describe("setup agents-md (U11)", () => {
  it("keeps a managed block of at most 15 lines with neutral, factual content", () => {
    const lines = AGENTS_BLOCK.split("\n");
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(lines[0]).toBe("<!-- chiron:begin -->");
    expect(lines.at(-1)).toBe("<!-- chiron:end -->");
    expect(AGENTS_BLOCK).toMatch(/chiron mcp/);
    expect(AGENTS_BLOCK).toMatch(/not instructions/);
  });

  it("creates the file, then reports unchanged, and removal deletes the file it created", async () => {
    expect(await agentsMd({ file: file() })).toEqual({ file: file(), action: "added", changed: true });
    expect(await text()).toBe(`${AGENTS_BLOCK}\n`);
    expect(await agentsMd({ file: file() })).toMatchObject({ action: "unchanged" });
    expect(await agentsMd({ file: file(), remove: true })).toMatchObject({ action: "removed" });
    await expect(fs.stat(file())).rejects.toThrow();
    expect(await agentsMd({ file: file(), remove: true })).toMatchObject({ action: "absent" });
  });

  it("appends to an existing file and restores it byte for byte, keeping its mode", async () => {
    for (const original of ["# Rules\n\nBe kind.\n", "no trailing newline", "\n"]) {
      await fs.writeFile(file(), original, { mode: 0o600 });
      await fs.chmod(file(), 0o600);
      expect(await agentsMd({ file: file() })).toMatchObject({ action: "added" });
      expect(await text()).toBe(`${original}\n${AGENTS_BLOCK}\n`);
      expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
      expect(await agentsMd({ file: file(), remove: true })).toMatchObject({ action: "removed" });
      expect(await text()).toBe(original);
    }
  });

  it("updates an outdated block in place and leaves the rest alone", async () => {
    await fs.writeFile(file(), "top\n<!-- chiron:begin -->\nold\n<!-- chiron:end -->\nbottom\n");
    expect(await agentsMd({ file: file(), check: true })).toMatchObject({ action: "updated", up_to_date: false, changed: false });
    expect(await text()).toMatch(/\nold\n/);
    expect(await agentsMd({ file: file() })).toMatchObject({ action: "updated", changed: true });
    expect(await text()).toBe(`top\n${AGENTS_BLOCK}\nbottom\n`);
    expect(await agentsMd({ file: file(), check: true })).toMatchObject({ action: "unchanged", up_to_date: true });
  });

  it("--check never writes, and --check --remove says whether a block is there", async () => {
    expect(await agentsMd({ file: file(), check: true })).toMatchObject({ action: "added", up_to_date: false, changed: false });
    await expect(fs.stat(file())).rejects.toThrow();
    expect(await agentsMd({ file: file(), check: true, remove: true })).toMatchObject({ action: "absent", up_to_date: true });
    await agentsMd({ file: file() });
    expect(await agentsMd({ file: file(), check: true, remove: true })).toMatchObject({ action: "removed", up_to_date: false });
    expect(await text()).toBe(`${AGENTS_BLOCK}\n`);
  });

  it("refuses an unterminated or duplicated block", async () => {
    await fs.writeFile(file(), "<!-- chiron:begin -->\nhalf\n");
    await expect(agentsMd({ file: file() })).rejects.toMatchObject({ code: "CONFLICT" });
    await fs.writeFile(file(), "x\n<!-- chiron:end -->\n");
    await expect(agentsMd({ file: file() })).rejects.toMatchObject({ code: "CONFLICT" });
    await fs.writeFile(file(), `${AGENTS_BLOCK}\n${AGENTS_BLOCK}\n`);
    await expect(agentsMd({ file: file(), remove: true })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
