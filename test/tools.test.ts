import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FilloutApiClient, MockFilloutClient, formatSubmission } from "../src/fillout.js";
import { createServer } from "../src/tools.js";

async function connectedClient() {
  const server = createServer(new MockFilloutClient());
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.map((c) => c.text ?? "").join("\n");
}

test("registers exactly the five read-only tools, all annotated readOnlyHint", async () => {
  const client = await connectedClient();
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    ["get_form", "get_submission", "list_forms", "list_submissions", "submission_summary"],
  );
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be read-only`);
    assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} must not be destructive`);
  }
});

test("list_forms returns mock forms with IDs", async () => {
  const client = await connectedClient();
  const text = textOf(await client.callTool({ name: "list_forms", arguments: {} }));
  assert.match(text, /Customer feedback \(formId: demo-feedback\)/);
});

test("list_submissions filters by search text and reports the total", async () => {
  const client = await connectedClient();
  const text = textOf(
    await client.callTool({
      name: "list_submissions",
      arguments: { formId: "demo-feedback", search: "CSV", sort: "desc" },
    }),
  );
  assert.match(text, /2 submission\(s\) match/);
  assert.match(text, /Faster export to CSV/);
  assert.doesNotMatch(text, /More templates/);
});

test("submission_summary counts totals and per-question answers", async () => {
  const client = await connectedClient();
  const text = textOf(
    await client.callTool({ name: "submission_summary", arguments: { formId: "demo-feedback" } }),
  );
  assert.match(text, /Total submissions matching: 3/);
  assert.match(text, /How would you rate us\?: 3/);
});

test("get_submission returns one formatted submission", async () => {
  const client = await connectedClient();
  const text = textOf(
    await client.callTool({
      name: "get_submission",
      arguments: { formId: "demo-feedback", submissionId: "sub-002" },
    }),
  );
  assert.match(text, /Submission sub-002/);
  assert.match(text, /More templates for onboarding forms\./);
});

test("invalid arguments are rejected by schema validation", async () => {
  const client = await connectedClient();
  const result = await client.callTool({
    name: "list_submissions",
    arguments: { formId: "demo-feedback", limit: 999 },
  });
  assert.equal(result.isError, true);
});

test("missing API key produces a clear, actionable error (no network call)", async () => {
  const client = new FilloutApiClient({
    apiKey: undefined,
    fetchFn: async () => {
      throw new Error("fetch must not be called without a key");
    },
  });
  // Ensure env does not leak a key into this test.
  const saved = process.env.FILLOUT_API_KEY;
  delete process.env.FILLOUT_API_KEY;
  try {
    const noKey = new FilloutApiClient({
      fetchFn: async () => {
        throw new Error("fetch must not be called without a key");
      },
    });
    await assert.rejects(() => noKey.listForms(), /FILLOUT_API_KEY is not set/);
    await assert.rejects(() => client.listForms(), /FILLOUT_API_KEY is not set/);
  } finally {
    if (saved !== undefined) process.env.FILLOUT_API_KEY = saved;
  }
});

test("API client sends Bearer auth to the documented endpoints (stubbed fetch)", async () => {
  const calls: Array<{ url: string; auth: string | null; method?: string }> = [];
  const stubFetch = (async (url: URL | string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      auth: new Headers(init?.headers).get("Authorization"),
      method: init?.method,
    });
    return new Response(JSON.stringify({ responses: [], totalResponses: 0, pageCount: 1 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  const client = new FilloutApiClient({ apiKey: "test-key", fetchFn: stubFetch });
  await client.listSubmissions("abc123", { limit: 10, sort: "desc" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].auth, "Bearer test-key");
  assert.match(calls[0].url, /^https:\/\/api\.fillout\.com\/v1\/api\/forms\/abc123\/submissions\?/);
  assert.match(calls[0].url, /limit=10/);
  assert.match(calls[0].url, /sort=desc/);
});

test("formatSubmission renders empty answers explicitly", () => {
  const text = formatSubmission({
    submissionId: "x",
    submissionTime: "2026-01-01T00:00:00.000Z",
    questions: [{ id: "q", name: "Notes", type: "LongAnswer", value: "" }],
  });
  assert.match(text, /Notes: \(no answer\)/);
});

test("429 is retried with backoff and then succeeds", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  const stubFetch = (async () => {
    calls++;
    if (calls === 1) return new Response("rate limited", { status: 429, headers: { "retry-after": "1" } });
    return new Response(JSON.stringify([{ name: "F", formId: "f1" }]), { status: 200 });
  }) as typeof fetch;
  const client = new FilloutApiClient({
    apiKey: "k",
    fetchFn: stubFetch,
    sleepFn: async (ms) => { sleeps.push(ms); },
  });
  const forms = await client.listForms();
  assert.equal(forms[0].formId, "f1");
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [1000]);
});

test("401 fails fast with an actionable hint and no retry", async () => {
  let calls = 0;
  const stubFetch = (async () => {
    calls++;
    return new Response("unauthorized", { status: 401 });
  }) as typeof fetch;
  const client = new FilloutApiClient({ apiKey: "bad", fetchFn: stubFetch, sleepFn: async () => {} });
  await assert.rejects(() => client.listForms(), /401.*FILLOUT_API_KEY is correct/s);
  assert.equal(calls, 1);
});

test("persistent 5xx exhausts retries and explains itself", async () => {
  let calls = 0;
  const stubFetch = (async () => {
    calls++;
    return new Response("oops", { status: 503 });
  }) as typeof fetch;
  const client = new FilloutApiClient({ apiKey: "k", fetchFn: stubFetch, sleepFn: async () => {} });
  await assert.rejects(() => client.listForms(), /503.*already retried/s);
  assert.equal(calls, 3);
});

test("404 hints at verifying IDs and the EU base URL", async () => {
  const stubFetch = (async () => new Response("not found", { status: 404 })) as typeof fetch;
  const client = new FilloutApiClient({ apiKey: "k", fetchFn: stubFetch, sleepFn: async () => {} });
  await assert.rejects(() => client.getForm("nope"), /404.*list_forms.*eu-api\.fillout\.com/s);
});

test("invalid ISO dates are rejected before any API call", async () => {
  const client = await connectedClient();
  const result = await client.callTool({
    name: "list_submissions",
    arguments: { formId: "demo-feedback", afterDate: "last tuesday" },
  });
  assert.equal(result.isError, true);
});
