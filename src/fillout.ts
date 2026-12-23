/**
 * Minimal read-only client for the Fillout Forms REST API.
 *
 * Endpoints verified against Fillout's official API reference
 * (https://www.fillout.com/help/fillout-rest-api and the per-endpoint
 * OpenAPI pages under /help/api-reference/), checked 2026-12-23:
 *   GET /forms
 *   GET /forms/{formId}
 *   GET /forms/{formId}/submissions
 *   GET /forms/{formId}/submissions/{submissionId}
 * Base URL: https://api.fillout.com/v1/api (EU: https://eu-api.fillout.com/v1/api)
 * Auth: Authorization: Bearer <api_key>. Rate limit: 5 requests/second.
 *
 * This client intentionally implements GET requests only. The API key itself
 * is organization-wide and not scope-limited (per Fillout's docs), so the
 * read-only guarantee comes from this code never issuing a write request.
 * The `includeEditLink` parameter is deliberately not exposed: an edit link
 * is a write capability and has no place in a read-only server.
 */

export interface FilloutFormSummary {
  name: string;
  formId: string;
}

export interface QuestionResponse {
  id: string;
  name: string;
  type: string;
  value: unknown;
}

export interface Submission {
  submissionId: string;
  submissionTime: string;
  lastUpdatedAt?: string;
  questions: QuestionResponse[];
  [key: string]: unknown;
}

export interface SubmissionsResponse {
  responses: Submission[];
  totalResponses: number;
  pageCount: number;
}

export interface ListSubmissionsParams {
  limit?: number;
  offset?: number;
  afterDate?: string;
  beforeDate?: string;
  sort?: "asc" | "desc";
  search?: string;
  status?: "finished" | "in_progress";
}

export interface FilloutClient {
  listForms(): Promise<FilloutFormSummary[]>;
  getForm(formId: string): Promise<Record<string, unknown>>;
  listSubmissions(
    formId: string,
    params?: ListSubmissionsParams,
  ): Promise<SubmissionsResponse>;
  getSubmission(formId: string, submissionId: string): Promise<Submission>;
}

const DEFAULT_BASE_URL = "https://api.fillout.com/v1/api";

export class FilloutApiClient implements FilloutClient {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;

  constructor(opts?: {
    apiKey?: string;
    baseUrl?: string;
    fetchFn?: typeof fetch;
    sleepFn?: (ms: number) => Promise<void>;
    maxRetries?: number;
    timeoutMs?: number;
  }) {
    this.apiKey = opts?.apiKey ?? process.env.FILLOUT_API_KEY;
    this.baseUrl = (opts?.baseUrl ?? process.env.FILLOUT_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.fetchFn = opts?.fetchFn ?? fetch;
    this.sleepFn = opts?.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = opts?.maxRetries ?? 2;
    this.timeoutMs = opts?.timeoutMs ?? 15_000;
  }

  private async get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    if (!this.apiKey) {
      throw new Error(
        "FILLOUT_API_KEY is not set. Get a key from your Fillout dashboard " +
          "(organization name -> Settings -> Developer -> API key) and pass it " +
          "to this server via the FILLOUT_API_KEY environment variable. " +
          "To try the demo without an account, set FILLOUT_MOCK=1.",
      );
    }
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }

    // Bounded retries for transient failures only (429 rate limit, 5xx).
    // Auth/client errors fail fast with an actionable hint. All requests are
    // idempotent GETs, so retrying is safe.
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && err.name === "TimeoutError";
        lastError = new Error(
          timedOut
            ? `Fillout API request timed out after ${this.timeoutMs}ms on GET ${path}. Check your network connection and retry.`
            : `Could not reach the Fillout API on GET ${path} (${err instanceof Error ? err.message : String(err)}). Check your network connection and FILLOUT_BASE_URL.`,
        );
        if (attempt < this.maxRetries) {
          await this.sleepFn(500 * 2 ** attempt);
          continue;
        }
        throw lastError;
      }

      if (res.ok) return (await res.json()) as T;

      const body = (await res.text().catch(() => "")).slice(0, 300);
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 10_000)
          : 500 * 2 ** attempt;
        await this.sleepFn(waitMs);
        continue;
      }
      const hint =
        res.status === 401 || res.status === 403
          ? " Check that FILLOUT_API_KEY is correct, not revoked, and belongs to an organization admin."
          : res.status === 404
            ? " The form or submission ID was not found — call list_forms to verify IDs. If your organization is EU-hosted, set FILLOUT_BASE_URL=https://eu-api.fillout.com/v1/api."
            : res.status === 429
              ? " Fillout allows 5 requests/second per API key; this server already retried — wait a few seconds and try again."
              : res.status >= 500
                ? " This looks like a Fillout-side error; this server already retried — try again in a minute."
                : res.status === 400
                  ? " Check the parameters (dates must be ISO 8601). If your organization is EU-hosted, set FILLOUT_BASE_URL=https://eu-api.fillout.com/v1/api."
                  : "";
      throw new Error(`Fillout API ${res.status} on GET ${path}: ${body}${hint}`);
    }
    throw lastError ?? new Error(`Fillout API request failed on GET ${path}`);
  }

  listForms(): Promise<FilloutFormSummary[]> {
    return this.get<FilloutFormSummary[]>("/forms");
  }

  getForm(formId: string): Promise<Record<string, unknown>> {
    return this.get<Record<string, unknown>>(`/forms/${encodeURIComponent(formId)}`);
  }

  listSubmissions(formId: string, params: ListSubmissionsParams = {}): Promise<SubmissionsResponse> {
    return this.get<SubmissionsResponse>(`/forms/${encodeURIComponent(formId)}/submissions`, {
      limit: params.limit,
      offset: params.offset,
      afterDate: params.afterDate,
      beforeDate: params.beforeDate,
      sort: params.sort,
      search: params.search,
      status: params.status,
    });
  }

  async getSubmission(formId: string, submissionId: string): Promise<Submission> {
    const data = await this.get<{ submission: Submission }>(
      `/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(submissionId)}`,
    );
    return data.submission;
  }
}

/** Fixture data so the demo runs end-to-end with no Fillout account. */
export class MockFilloutClient implements FilloutClient {
  private readonly forms: FilloutFormSummary[] = [
    { name: "Customer feedback", formId: "demo-feedback" },
    { name: "Event registration", formId: "demo-event" },
  ];

  private readonly submissions: Submission[] = [
    {
      submissionId: "sub-001",
      submissionTime: "2026-12-20T10:15:00.000Z",
      questions: [
        { id: "q1", name: "How would you rate us?", type: "StarRating", value: 5 },
        { id: "q2", name: "What should we improve?", type: "LongAnswer", value: "Faster export to CSV, please." },
        { id: "q3", name: "Email", type: "EmailInput", value: "ana@example.com" },
      ],
    },
    {
      submissionId: "sub-002",
      submissionTime: "2026-12-21T14:02:00.000Z",
      questions: [
        { id: "q1", name: "How would you rate us?", type: "StarRating", value: 4 },
        { id: "q2", name: "What should we improve?", type: "LongAnswer", value: "More templates for onboarding forms." },
        { id: "q3", name: "Email", type: "EmailInput", value: "ben@example.com" },
      ],
    },
    {
      submissionId: "sub-003",
      submissionTime: "2026-12-22T09:40:00.000Z",
      questions: [
        { id: "q1", name: "How would you rate us?", type: "StarRating", value: 5 },
        { id: "q2", name: "What should we improve?", type: "LongAnswer", value: "CSV export would save us an hour a week." },
        { id: "q3", name: "Email", type: "EmailInput", value: "cy@example.com" },
      ],
    },
  ];

  async listForms(): Promise<FilloutFormSummary[]> {
    return this.forms;
  }

  async getForm(formId: string): Promise<Record<string, unknown>> {
    const form = this.forms.find((f) => f.formId === formId);
    if (!form) throw new Error(`Form not found: ${formId} (mock data)`);
    return {
      id: form.formId,
      name: form.name,
      questions: [
        { id: "q1", name: "How would you rate us?", type: "StarRating" },
        { id: "q2", name: "What should we improve?", type: "LongAnswer" },
        { id: "q3", name: "Email", type: "EmailInput" },
      ],
    };
  }

  async listSubmissions(formId: string, params: ListSubmissionsParams = {}): Promise<SubmissionsResponse> {
    await this.getForm(formId);
    let rows = [...this.submissions];
    if (params.afterDate) rows = rows.filter((r) => r.submissionTime > params.afterDate!);
    if (params.beforeDate) rows = rows.filter((r) => r.submissionTime < params.beforeDate!);
    if (params.search) {
      const needle = params.search.toLowerCase();
      rows = rows.filter((r) => JSON.stringify(r.questions).toLowerCase().includes(needle));
    }
    rows.sort((a, b) =>
      params.sort === "desc"
        ? b.submissionTime.localeCompare(a.submissionTime)
        : a.submissionTime.localeCompare(b.submissionTime),
    );
    const limit = params.limit ?? 50;
    const offset = params.offset ?? 0;
    return {
      responses: rows.slice(offset, offset + limit),
      totalResponses: rows.length,
      pageCount: Math.max(1, Math.ceil(rows.length / limit)),
    };
  }

  async getSubmission(formId: string, submissionId: string): Promise<Submission> {
    await this.getForm(formId);
    const sub = this.submissions.find((s) => s.submissionId === submissionId);
    if (!sub) throw new Error(`Submission not found: ${submissionId} (mock data)`);
    return sub;
  }
}

export function createClientFromEnv(): FilloutClient {
  return process.env.FILLOUT_MOCK === "1" ? new MockFilloutClient() : new FilloutApiClient();
}

/** Compact, model-friendly rendering of one submission's answers. */
export function formatSubmission(sub: Submission): string {
  const lines = [`Submission ${sub.submissionId} at ${sub.submissionTime}`];
  for (const q of sub.questions ?? []) {
    const value =
      q.value === null || q.value === undefined || q.value === ""
        ? "(no answer)"
        : typeof q.value === "object"
          ? JSON.stringify(q.value)
          : String(q.value);
    lines.push(`- ${q.name}: ${value}`);
  }
  return lines.join("\n");
}
