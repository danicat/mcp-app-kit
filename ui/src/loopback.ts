// Copyright 2026 Daniela Petruzalek
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

export type LoopbackFetchCauseKind =
  | "network"
  | "timeout"
  | "auth"
  | "http"
  | "cors";

export interface LoopbackFetchErrorOptions {
  url: string;
  status?: number;
  causeKind: LoopbackFetchCauseKind;
  action: string;
  detail: string;
  recovery: string;
  cause?: unknown;
}

export class LoopbackFetchError extends Error {
  readonly url: string;
  readonly status: number | undefined;
  readonly causeKind: LoopbackFetchCauseKind;
  readonly action: string;
  readonly detail: string;
  readonly recovery: string;

  constructor(opts: LoopbackFetchErrorOptions) {
    const cleanAction = opts.action.trim() || "Local server request";
    const cleanDetail = opts.detail.trim();
    const cleanRecovery = opts.recovery.trim();
    const message = `${cleanAction} failed: ${cleanDetail}${cleanRecovery ? ` ${cleanRecovery}` : ""}`;
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "LoopbackFetchError";
    this.url = opts.url;
    this.status = opts.status;
    this.causeKind = opts.causeKind;
    this.action = cleanAction;
    this.detail = cleanDetail;
    this.recovery = cleanRecovery;
  }
}

export interface LoopbackFetchOptions extends RequestInit {
  /** Optional bearer token attached as `Authorization: Bearer <token>`. */
  token?: string;
  /** Request timeout in milliseconds. Defaults to 15000. */
  timeoutMs?: number;
  /** Human-readable action description (e.g. `"Load canvas layer"`). */
  action?: string;
  /** Optional custom `fetch` implementation for tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_SERVER_DETAIL_LEN = 240;
const CORS_HINT_RE = /\bcors\b|cross-origin|access-control-allow-origin/i;

function formatTimeoutSeconds(timeoutMs: number): string {
  const seconds = timeoutMs / 1000;
  return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
}

function extractServerMessage(rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return "";
  }
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const candidate =
        (typeof parsed.error === "string" && parsed.error.trim()) ||
        (typeof parsed.message === "string" && parsed.message.trim()) ||
        (typeof parsed.detail === "string" && parsed.detail.trim()) ||
        "";
      if (candidate) {
        return candidate.slice(0, MAX_SERVER_DETAIL_LEN);
      }
    } catch {
      // Fall through to plain-text snippet.
    }
  }
  // Strip noisy HTML tags if a proxy/server returned an HTML error page.
  if (trimmed.startsWith("<")) {
    return "";
  }
  return trimmed.slice(0, MAX_SERVER_DETAIL_LEN);
}

function composeSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal | null,
): {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  let timedOut = false;

  if (
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
  ) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const onTimeout = (): void => {
      timedOut = true;
    };
    timeoutSignal.addEventListener("abort", onTimeout, { once: true });

    if (callerSignal) {
      if (typeof AbortSignal.any === "function") {
        const combined = AbortSignal.any([callerSignal, timeoutSignal]);
        return {
          signal: combined,
          didTimeout: () => timedOut || timeoutSignal.aborted,
          cleanup: () => {
            timeoutSignal.removeEventListener("abort", onTimeout);
          },
        };
      }
    } else {
      return {
        signal: timeoutSignal,
        didTimeout: () => timedOut || timeoutSignal.aborted,
        cleanup: () => {
          timeoutSignal.removeEventListener("abort", onTimeout);
        },
      };
    }
  }

  // Fallback for runtimes without AbortSignal.timeout or AbortSignal.any.
  const controller = new AbortController();
  const onCallerAbort = (): void => {
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Request timed out", "TimeoutError"));
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

function classifyThrownError(
  err: unknown,
  url: string,
  action: string,
  timeoutMs: number,
  timedOut: boolean,
  callerAborted: boolean,
): LoopbackFetchError {
  const errName = err instanceof Error ? err.name : "";
  const errMsg = err instanceof Error ? err.message : String(err ?? "");

  if (timedOut || errName === "TimeoutError") {
    return new LoopbackFetchError({
      url,
      causeKind: "timeout",
      action,
      detail: `The local server did not respond within ${formatTimeoutSeconds(timeoutMs)}.`,
      recovery:
        "Check that the plugin server is still running, then try again.",
      cause: err,
    });
  }

  if (callerAborted || errName === "AbortError") {
    return new LoopbackFetchError({
      url,
      causeKind: "timeout",
      action,
      detail: "The request to the local server was cancelled before it completed.",
      recovery: "Retry the action if you still need this data.",
      cause: err,
    });
  }

  if (CORS_HINT_RE.test(errMsg)) {
    return new LoopbackFetchError({
      url,
      causeKind: "cors",
      action,
      detail: "The browser blocked the local server request due to CORS policy.",
      recovery:
        "Re-open the pane from chat so the server allows this app origin.",
      cause: err,
    });
  }

  return new LoopbackFetchError({
    url,
    causeKind: "network",
    action,
    detail:
      "Could not reach the local loopback server (it may have restarted or closed).",
    recovery:
      "Re-open the tool from chat to reconnect to the local server, then try again.",
    cause: err,
  });
}

async function classifyHttpError(
  response: Response,
  url: string,
  action: string,
): Promise<LoopbackFetchError> {
  const status = response.status;
  let serverDetail = "";
  try {
    const raw = await response.text();
    serverDetail = extractServerMessage(raw);
  } catch {
    // Ignore unreadable response body.
  }

  const withServerDetail = (fallback: string): string =>
    serverDetail ? `${serverDetail} (HTTP ${status}).` : fallback;

  if (status === 401) {
    return new LoopbackFetchError({
      url,
      status,
      causeKind: "auth",
      action,
      detail: withServerDetail(
        "Your local session token expired or was rejected (HTTP 401).",
      ),
      recovery:
        "Re-open the pane from chat to obtain a fresh local session token.",
    });
  }

  if (status === 403) {
    return new LoopbackFetchError({
      url,
      status,
      causeKind: "auth",
      action,
      detail: withServerDetail(
        "Access to this local server endpoint was denied (HTTP 403).",
      ),
      recovery:
        "Verify the active workspace binding and session token, then retry.",
    });
  }

  if (status === 404) {
    return new LoopbackFetchError({
      url,
      status,
      causeKind: "http",
      action,
      detail: withServerDetail(
        "The requested local resource was not found (HTTP 404).",
      ),
      recovery:
        "Refresh the view or confirm the file still exists in your workspace.",
    });
  }

  if (status >= 500) {
    return new LoopbackFetchError({
      url,
      status,
      causeKind: "http",
      action,
      detail: withServerDetail(
        `The local server encountered an internal error (HTTP ${status}).`,
      ),
      recovery:
        "Retry the action, or inspect the plugin server logs if the problem continues.",
    });
  }

  return new LoopbackFetchError({
    url,
    status,
    causeKind: "http",
    action,
    detail: withServerDetail(
      `The local server rejected the request (HTTP ${status}).`,
    ),
    recovery: "Check your inputs and try again.",
  });
}

/**
 * Fetches a local loopback asset or API endpoint with bearer-token injection,
 * bounded timeout handling, and plain-English actionable `LoopbackFetchError`
 * diagnostics (never leaking bare `"Failed to fetch"`).
 */
export async function fetchLoopback(
  url: string,
  opts: LoopbackFetchOptions = {},
): Promise<Response> {
  const {
    token,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    action = "Local server request",
    fetchImpl = globalThis.fetch,
    signal: callerSignal,
    headers: rawHeaders,
    ...restInit
  } = opts;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("timeoutMs must be a positive finite number.");
  }

  if (typeof fetchImpl !== "function") {
    throw new LoopbackFetchError({
      url,
      causeKind: "network",
      action,
      detail: "The runtime fetch API is unavailable.",
      recovery: "Reload the pane in a supported browser host.",
    });
  }

  const headers = new Headers(rawHeaders);
  if (typeof token === "string" && token.trim().length > 0) {
    headers.set("Authorization", `Bearer ${token.trim()}`);
  }

  const composed = composeSignal(timeoutMs, callerSignal);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...restInit,
      headers,
      signal: composed.signal,
    });
  } catch (err) {
    throw classifyThrownError(
      err,
      url,
      action,
      timeoutMs,
      composed.didTimeout(),
      Boolean(callerSignal?.aborted),
    );
  } finally {
    composed.cleanup();
  }

  if (!response.ok) {
    throw await classifyHttpError(response, url, action);
  }

  return response;
}
