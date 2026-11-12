import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { VERSION } from "./core/version.js";
import { defaultRuntime } from "./runtime.js";
import { SERVER_INSTRUCTIONS } from "./tools/instructions.js";
import { TOOLS, invoke } from "./tools/registry.js";

const rt = defaultRuntime("mcp");
const server = new McpServer({ name: "chiron", version: VERSION }, { instructions: SERVER_INSTRUCTIONS });

for (const tool of TOOLS) {
  server.registerTool(
    tool.name,
    { title: tool.title, description: tool.description, inputSchema: tool.shape, annotations: { ...tool.annotations } },
    async (args: unknown) => {
      // The server never derives the project from its own working directory.
      const out = await invoke(rt, tool.name, args, { discover: false });
      return { content: [{ type: "text" as const, text: JSON.stringify(out, null, 2) }], ...(out.ok ? {} : { isError: true }) };
    },
  );
}

await server.connect(new StdioServerTransport());
