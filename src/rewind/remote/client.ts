// The typed client of one workspace on the Rewind server. Every call carries a fresh session
// token, every answer is validated, and every failure is a typed value. It never retries a
// failed write on its own, never invents data and knows nothing about the guest demo.

import { z } from "zod";
import * as s from "./schemas.ts";

export type ApiFailure =
  | { kind: "signed-out" }
  /** No answer: offline, asleep, blocked or too slow. For a write, it may or may not have happened. */
  | { kind: "unreachable" }
  /** The request was abandoned by this app (the screen or the workspace changed). */
  | { kind: "aborted" }
  /** The server answered with something this app does not recognise. */
  | { kind: "invalid-response" }
  | {
      kind: "refused";
      status: number;
      code: string;
      fieldErrors: readonly { field: string; message: string }[];
      details: Readonly<Record<string, unknown>>;
      retryAfterSeconds: number | null;
    };

export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };

export interface ClientDeps {
  baseUrl: string;
  organizationId: string;
  /** A session token for the signed-in person, or null when signed out. `fresh` skips any cached one. */
  getToken: (options?: { fresh: boolean }) => Promise<string | null>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /**
   * The server refused the person, not just the request: the session was not accepted or access was
   * refused. The app re-checks the account, so what was loaded does not stay on screen.
   */
  onAccessRefused?: () => void;
}

/** True when a failed write might still have been applied, so only the identical request may be resent. */
export function outcomeUnknown(error: ApiFailure): boolean {
  if (error.kind === "unreachable" || error.kind === "aborted" || error.kind === "invalid-response") return true;
  return error.kind === "refused" && error.status >= 500 && error.code !== "TEMPORARILY_UNAVAILABLE";
}

function refusesThePerson(error: ApiFailure): boolean {
  if (error.kind === "signed-out") return true;
  return error.kind === "refused" && (error.status === 401 || (error.status === 403 && error.code === "ACCESS_DENIED"));
}

type Query = Record<string, string | number | boolean | null | undefined>;

export interface PageQuery {
  page?: number;
  size?: number;
}
export interface ScopeQuery {
  facility?: string;
  zone?: string;
  sku?: string;
}
export interface TransactionQuery extends PageQuery, ScopeQuery {
  type?: s.TransactionType;
  documentRef?: string;
  occurredFrom?: string;
  occurredTo?: string;
  throughSequence?: number;
  order?: "newest" | "oldest";
}
export interface PointInHistory {
  opening?: boolean;
  sequence?: number;
  beforeTransaction?: string;
  afterTransaction?: string;
  recordedAt?: string;
}
export interface MovementBody {
  transactionId: string;
  type: "receipt" | "sale" | "adjustment";
  facility: string;
  zone: string;
  sku: string;
  quantity: number;
  documentRef: string;
  expectedPositionVersion: number;
}
export interface ApprovalBody {
  previewId: string;
  planDigest: string;
  acknowledgeMissingEvidence: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READ_TIMEOUT = 30_000;
const LOAD_TIMEOUT = 150_000;

interface Send {
  method?: "GET" | "POST";
  query?: Query;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function createClient(deps: ClientDeps) {
  if (!UUID.test(deps.organizationId)) throw new Error("A workspace id is required");
  const root = `/api/v1/organizations/${deps.organizationId}`;

  async function send<T>(schema: z.ZodType<T>, path: string, options: Send = {}): Promise<Result<T>> {
    const result = await exchange(schema, path, options);
    if (!result.ok && refusesThePerson(result.error)) deps.onAccessRefused?.();
    return result;
  }

  async function exchange<T>(schema: z.ZodType<T>, path: string, options: Send): Promise<Result<T>> {
    const url = new URL(deps.baseUrl + root + path);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(name, String(value));
    }
    const timeout = AbortSignal.timeout(options.timeoutMs ?? deps.timeoutMs ?? READ_TIMEOUT);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

    // A token lives about a minute. If one is refused, one fresh token is tried; a refused
    // request was not processed, so repeating it cannot apply anything twice.
    for (const fresh of [false, true]) {
      let token: string | null;
      try {
        token = await deps.getToken({ fresh });
      } catch {
        return { ok: false, error: { kind: "signed-out" } };
      }
      if (!token) return { ok: false, error: { kind: "signed-out" } };
      if (options.signal?.aborted) return { ok: false, error: { kind: "aborted" } };

      const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      if (options.body !== undefined) headers["Content-Type"] = "application/json";
      if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;

      let response: Response;
      let payload: unknown;
      try {
        response = await (deps.fetchImpl ?? fetch)(url.toString(), {
          method: options.method ?? "GET",
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          credentials: "omit",
          cache: "no-store",
          signal,
        });
      } catch {
        return { ok: false, error: { kind: options.signal?.aborted ? "aborted" : "unreachable" } };
      }
      try {
        payload = await response.json();
      } catch {
        if (response.ok) return { ok: false, error: { kind: "invalid-response" } };
        payload = null;
      }
      if (response.ok) {
        const parsed = schema.safeParse(payload);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: "invalid-response" } };
      }
      if (response.status === 401 && !fresh) continue;
      const known = s.apiErrorSchema.safeParse(payload);
      const retry = Number(response.headers.get("Retry-After"));
      return {
        ok: false,
        error: {
          kind: "refused",
          status: response.status,
          code: known.success ? known.data.code : "UNRECOGNISED",
          fieldErrors: known.success ? known.data.fieldErrors : [],
          details: known.success ? known.data.details : {},
          retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : null,
        },
      };
    }
    return { ok: false, error: { kind: "signed-out" } };
  }

  const get = <T>(schema: z.ZodType<T>, path: string, query?: object, signal?: AbortSignal) => send(schema, path, { query: query as Query, signal });
  const incidentPath = (ref: string) => `/incidents/${encodeURIComponent(ref)}`;

  return {
    organizationId: deps.organizationId,
    starterStatus: (signal?: AbortSignal) => get(s.starterSchema, "/starter-dataset", undefined, signal),
    loadStarter: () => send(s.starterSchema, "/starter-dataset", { method: "POST", timeoutMs: LOAD_TIMEOUT }),

    facilities: (signal?: AbortSignal) => get(z.array(s.facilitySchema), "/facilities", undefined, signal),
    products: (query: PageQuery & { search?: string }, signal?: AbortSignal) => get(s.pageOf(s.productSchema), "/products", query, signal),
    inventory: (query: PageQuery & ScopeQuery, signal?: AbortSignal) => get(s.pageOf(s.stockSchema), "/inventory", query, signal),
    history: (query: PageQuery & ScopeQuery & PointInHistory, signal?: AbortSignal) => get(s.historySchema, "/inventory/history", query, signal),
    retrospective: (query: Required<ScopeQuery> & PointInHistory, signal?: AbortSignal) =>
      get(s.retrospectiveSchema, "/inventory/retrospective", query, signal),
    counts: (query: PageQuery & ScopeQuery, signal?: AbortSignal) => get(s.pageOf(s.physicalCountSchema), "/physical-counts", query, signal),

    transactions: (query: TransactionQuery, signal?: AbortSignal) => get(s.transactionPageSchema, "/transactions", query, signal),
    transaction: (id: string, signal?: AbortSignal) => get(s.transactionDetailSchema, `/transactions/${encodeURIComponent(id)}`, undefined, signal),
    recordMovement: (body: MovementBody, idempotencyKey: string) => send(s.movementSchema, "/movements", { method: "POST", body, idempotencyKey }),

    incidents: (query: PageQuery & { status?: "open" | "compensated" }, signal?: AbortSignal) =>
      get(s.pageOf(s.incidentSchema), "/incidents", query, signal),
    duplicates: (query: PageQuery, signal?: AbortSignal) => get(s.pageOf(s.duplicateSchema), "/duplicate-candidates", query, signal),
    assessment: (ref: string, signal?: AbortSignal) => get(s.assessmentSchema, `${incidentPath(ref)}/recovery-assessment`, undefined, signal),
    createPreview: (ref: string) => send(s.previewSchema, `${incidentPath(ref)}/recovery-previews`, { method: "POST" }),
    approve: (ref: string, body: ApprovalBody, idempotencyKey: string) =>
      send(s.approvalSchema, `${incidentPath(ref)}/recovery-approvals`, { method: "POST", body, idempotencyKey }),
    verification: (ref: string, signal?: AbortSignal) => get(s.verificationSchema, `${incidentPath(ref)}/recovery-verification`, undefined, signal),
    recoveries: (query: PageQuery, signal?: AbortSignal) => get(s.pageOf(s.recoverySchema), "/recoveries", query, signal),

    auditEvents: (query: PageQuery & { action?: string }, signal?: AbortSignal) => get(s.pageOf(s.auditSchema), "/audit-events", query, signal),
    rejections: (query: PageQuery & { reason?: string }, signal?: AbortSignal) =>
      get(s.pageOf(s.rejectionSchema), "/operation-rejections", query, signal),

    /** Checks the records against the security rules now. It changes no stock record and is safe to repeat. */
    securityScan: (signal?: AbortSignal) => send(s.securitySummarySchema, "/security/scan", { method: "POST", signal }),
    securityAlerts: (query: PageQuery & { status: "open" | "resolved" }, signal?: AbortSignal) =>
      get(s.pageOf(s.securityAlertSchema), "/security/alerts", query, signal),
    /** Repeating the same conclusion changes nothing, so no request key is needed. */
    resolveAlert: (alertId: string, resolution: "expected" | "handled" | "false_alarm") =>
      send(s.securityAlertSchema, `/security/alerts/${encodeURIComponent(alertId)}/resolution`, { method: "POST", body: { resolution } }),
    securityExport: (kind: "alerts" | "audit" | "events", format: "csv" | "json") =>
      send(s.securityExportSchema, "/security/exports", { method: "POST", body: { kind, format }, timeoutMs: LOAD_TIMEOUT }),
  };
}

export type WorkspaceClient = ReturnType<typeof createClient>;
