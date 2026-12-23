/**
 * One-command demo: runs the server in mock mode and plays a realistic
 * assistant conversation against it. No Fillout account or API key needed.
 *   npm run demo
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MockFilloutClient } from "../src/fillout.js";
import { createServer } from "../src/tools.js";

const server = createServer(new MockFilloutClient());
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "demo", version: "0.1.0" });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

async function ask(question: string, tool: string, args: Record<string, unknown>) {
  console.log(`\nUser: ${question}`);
  console.log(`Assistant calls ${tool}(${JSON.stringify(args)})`);
  const result = await client.callTool({ name: tool, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  console.log(content.map((c) => c.text ?? "").join("\n"));
}

console.log("Fillout MCP demo (mock data, read-only)");
await ask("What forms do I have in Fillout?", "list_forms", {});
await ask(
  "How many responses did the feedback form get, and is everyone answering?",
  "submission_summary",
  { formId: "demo-feedback" },
);
await ask(
  "Show me the feedback that mentions CSV.",
  "list_submissions",
  { formId: "demo-feedback", search: "CSV", sort: "desc" },
);
await client.close();
