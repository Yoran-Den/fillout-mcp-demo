import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatSubmission, type FilloutClient } from "./fillout.js";

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorResult(err: unknown) {
  return {
    content: [
      { type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` },
    ],
    isError: true,
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;

const isoDateTime = (label: string) =>
  z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), `${label} must be an ISO 8601 date-time, e.g. 2026-12-01T00:00:00Z`)
    .describe(`Only submissions ${label === "afterDate" ? "after" : "before"} this ISO 8601 date-time`);

export function createServer(client: FilloutClient): McpServer {
  const server = new McpServer({ name: "fillout-mcp-demo", version: "0.1.0" });

  server.registerTool(
    "list_forms",
    {
      description:
        "List all Fillout forms in the account (name and formId). Start here to find the formId other tools need.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const forms = await client.listForms();
        if (forms.length === 0) return textResult("No forms found in this Fillout account.");
        return textResult(
          forms.map((f) => `- ${f.name} (formId: ${f.formId})`).join("\n"),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "get_form",
    {
      description:
        "Get a form's metadata: its questions (id, name, type), calculations, URL parameters, scheduling and payment fields.",
      inputSchema: { formId: z.string().min(1).describe("The form's public ID, from list_forms") },
      annotations: READ_ONLY,
    },
    async ({ formId }) => {
      try {
        const form = await client.getForm(formId);
        return textResult(JSON.stringify(form, null, 2));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "list_submissions",
    {
      description:
        "List submissions for a form, newest or oldest first, with optional date range and text search filters. " +
        "Returns each submission's answers plus the total count matching the filters.",
      inputSchema: {
        formId: z.string().min(1).describe("The form's public ID, from list_forms"),
        limit: z.number().int().min(1).max(150).optional().describe("Max submissions to return (1-150, default 50)"),
        offset: z.number().int().min(0).max(100_000).optional().describe("Pagination offset (default 0)"),
        afterDate: isoDateTime("afterDate").optional(),
        beforeDate: isoDateTime("beforeDate").optional(),
        sort: z.enum(["asc", "desc"]).optional().describe("Sort by submission time (default asc; use desc for most recent first)"),
        search: z.string().min(1).max(200).optional().describe("Only submissions containing this text"),
        status: z
          .enum(["finished", "in_progress"])
          .optional()
          .describe("finished (default) or in_progress (unfinished; needs a Business+ plan)"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, ...params }) => {
      try {
        const data = await client.listSubmissions(formId, params);
        const header = `${data.totalResponses} submission(s) match; showing ${data.responses.length} (page count: ${data.pageCount}).`;
        const body = data.responses.map(formatSubmission).join("\n\n");
        return textResult(body ? `${header}\n\n${body}` : header);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "get_submission",
    {
      description: "Get one submission in full by its submissionId.",
      inputSchema: {
        formId: z.string().min(1).describe("The form's public ID, from list_forms"),
        submissionId: z.string().min(1).describe("The submission ID, from list_submissions"),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, submissionId }) => {
      try {
        const sub = await client.getSubmission(formId, submissionId);
        return textResult(formatSubmission(sub));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "submission_summary",
    {
      description:
        "Summarize a form's submissions in a date range: total count, most recent submission time, " +
        "and how many of the sampled submissions answered each question. Useful for questions like " +
        "'how many responses did we get last week and what are people saying?' (follow up with list_submissions for the text).",
      inputSchema: {
        formId: z.string().min(1).describe("The form's public ID, from list_forms"),
        afterDate: isoDateTime("afterDate").optional(),
        beforeDate: isoDateTime("beforeDate").optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ formId, afterDate, beforeDate }) => {
      try {
        const data = await client.listSubmissions(formId, {
          limit: 150,
          sort: "desc",
          afterDate,
          beforeDate,
        });
        const answered = new Map<string, number>();
        for (const sub of data.responses) {
          for (const q of sub.questions ?? []) {
            if (q.value !== null && q.value !== undefined && q.value !== "") {
              answered.set(q.name, (answered.get(q.name) ?? 0) + 1);
            }
          }
        }
        const lines = [
          `Total submissions matching: ${data.totalResponses}`,
          `Sampled for breakdown: ${data.responses.length} most recent`,
        ];
        if (data.responses.length > 0) {
          lines.push(`Most recent submission: ${data.responses[0].submissionTime}`);
          lines.push("Answers per question (in sample):");
          for (const [name, count] of answered) lines.push(`- ${name}: ${count}`);
        }
        return textResult(lines.join("\n"));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
