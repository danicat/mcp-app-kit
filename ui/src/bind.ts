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

export interface BoundWorkspacePayload {
  workspace: string;
  target?: string;
  worktree?: {
    isLinked?: boolean;
    branch?: string;
    repo?: string;
  };
  [key: string]: unknown;
}

export type BindWaitBurstResult<TWorkspace = BoundWorkspacePayload> =
  | { status: "bound"; payload: TWorkspace }
  | { status: "pending" }
  | { status: "error"; message: string };

export interface WaitForBindTokenOptions<TWorkspace = BoundWorkspacePayload> {
  token: string;
  callWaitTool: (
    params: { bind_token: string; timeout_ms: number },
    signal: AbortSignal,
  ) => Promise<BindWaitBurstResult<TWorkspace>>;
  /** Duration of each sequential long-poll burst in milliseconds. Defaults to 12000. */
  burstMs?: number;
  /** Maximum total wait window in milliseconds. Defaults to 60000. */
  maxWaitMs?: number;
  /** Optional external abort signal (for example, when a native tool-result binds the view first). */
  signal?: AbortSignal;
  /** Optional clock override for deterministic unit tests. */
  now?: () => number;
}

export interface SendMessageResult {
  isError?: boolean;
}

export interface ConnectWorkspaceViewOptions<TWorkspace = BoundWorkspacePayload> {
  /** Human-readable application name shown in the Connect Workspace card and message envelope. */
  appName: string;
  /** Exact MCP entrypoint tool name the host agent should call to bind the workspace. */
  entrypointTool: string;
  /** Whether the host advertised chat `message` capability. When false, degrades to plain text. */
  canSendMessage: boolean;
  /** Sends a plain-text message turn via `ui/message`. Invoked strictly inside a button click handler. */
  sendMessage?: (text: string) => Promise<SendMessageResult | void>;
  /** Issues one bounded wait burst against the app-only wait tool. */
  callWaitTool?: WaitForBindTokenOptions<TWorkspace>["callWaitTool"];
  /** Invoked once when the workspace binds (via wait tool or external native tool-result). */
  onBound: (payload: TWorkspace) => void;
  /** Optional burst duration in milliseconds. Defaults to 12000. */
  burstMs?: number;
  /** Optional max wait duration in milliseconds. Defaults to 60000. */
  maxWaitMs?: number;
  /** Optional custom token generator override for testing. */
  generateToken?: () => string;
  /** Optional document override for testing. */
  document?: Document;
}

export type ConnectWorkspaceState = "idle" | "connecting" | "bound" | "error";

export interface ConnectWorkspaceViewHandle<TWorkspace = BoundWorkspacePayload> {
  readonly element: HTMLElement;
  /** Updates whether the host supports `ui/message` (e.g. after async `app.connect()` resolves). */
  setCanSendMessage: (canSend: boolean) => void;
  /** Immediately cancels any active wait loop and marks the view bound from a native tool-result. */
  notifyExternalBound: (payload: TWorkspace) => void;
  /** Cancels an active wait loop and resets the UI back to idle. */
  cancel: () => void;
  /** Returns the current view state. */
  getState: () => ConnectWorkspaceState;
  /** Cleans up listeners and cancels any in-flight wait. */
  destroy: () => void;
}

export class BindAbortedError extends Error {
  readonly code = "BIND_ABORTED";

  constructor(message = "Workspace connection was cancelled.") {
    super(message);
    this.name = "AbortError";
  }
}

export class BindTimeoutError extends Error {
  readonly code = "BIND_TIMEOUT";

  constructor(
    message = "Timed out waiting for the workspace to connect. Try again or open the tool card in chat.",
  ) {
    super(message);
    this.name = "BindTimeoutError";
  }
}

export const MIN_BIND_TOKEN_LEN = 24;
export const MAX_BIND_TOKEN_LEN = 64;

const DEFAULT_TOKEN_BYTES = 24; // Produces 32 base64url chars
const MIN_TOKEN_BYTES = 18; // Produces 24 base64url chars (MIN_BIND_TOKEN_LEN)
const MAX_TOKEN_BYTES = 48; // Produces 64 base64url chars (MAX_BIND_TOKEN_LEN)
const DEFAULT_BURST_MS = 12_000;
const DEFAULT_MAX_WAIT_MS = 60_000;
const BIND_TOKEN_RE = /^[A-Za-z0-9_-]+$/;
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * Validates that a bind token matches Go `bind/store.go` rules:
 * length 24..64 and URL-safe characters `[A-Za-z0-9_-]`.
 */
export function isValidBindToken(token: string): boolean {
  return (
    token.length >= MIN_BIND_TOKEN_LEN &&
    token.length <= MAX_BIND_TOKEN_LEN &&
    BIND_TOKEN_RE.test(token)
  );
}

function encodeBase64Url(bytes: Uint8Array): string {
  let output = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const chunk = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    output +=
      BASE64URL_ALPHABET[(chunk >> 18) & 63]! +
      BASE64URL_ALPHABET[(chunk >> 12) & 63]! +
      BASE64URL_ALPHABET[(chunk >> 6) & 63]! +
      BASE64URL_ALPHABET[chunk & 63]!;
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const chunk = bytes[i]! << 16;
    output +=
      BASE64URL_ALPHABET[(chunk >> 18) & 63]! +
      BASE64URL_ALPHABET[(chunk >> 12) & 63]!;
  } else if (remaining === 2) {
    const chunk = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    output +=
      BASE64URL_ALPHABET[(chunk >> 18) & 63]! +
      BASE64URL_ALPHABET[(chunk >> 12) & 63]! +
      BASE64URL_ALPHABET[(chunk >> 6) & 63]!;
  }
  return output;
}

/**
 * Generates a cryptographically random URL-safe bind token (default 32 characters
 * from 24 random bytes; supports 18..48 bytes yielding 24..64 characters matching
 * `[A-Za-z0-9_-]`) using `crypto.getRandomValues`.
 */
export function generateBindToken(byteLength = DEFAULT_TOKEN_BYTES): string {
  if (
    !Number.isInteger(byteLength) ||
    byteLength < MIN_TOKEN_BYTES ||
    byteLength > MAX_TOKEN_BYTES
  ) {
    throw new RangeError(
      `byteLength must be an integer between ${MIN_TOKEN_BYTES} and ${MAX_TOKEN_BYTES}.`,
    );
  }
  if (
    typeof globalThis.crypto === "undefined" ||
    typeof globalThis.crypto.getRandomValues !== "function"
  ) {
    throw new Error("Secure random generator (crypto.getRandomValues) is unavailable.");
  }
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

/**
 * Formats the exact plain-text Connect Workspace message envelope sent via `ui/message`.
 */
export function formatConnectMessage(
  appName: string,
  entrypointTool: string,
  token: string,
): string {
  const cleanAppName = appName.trim();
  const cleanTool = entrypointTool.trim();
  const cleanToken = token.trim();
  if (!cleanAppName) {
    throw new Error("appName is required to format a Connect Workspace message.");
  }
  if (!cleanTool) {
    throw new Error("entrypointTool is required to format a Connect Workspace message.");
  }
  if (!isValidBindToken(cleanToken)) {
    throw new Error(
      `token must be ${MIN_BIND_TOKEN_LEN} to ${MAX_BIND_TOKEN_LEN} URL-safe characters ([A-Za-z0-9_-]).`,
    );
  }
  return `[${cleanAppName} · Connect Workspace]\nOpen this conversation's active workspace in ${cleanAppName} by calling ${cleanTool} with the active workspace path and bind_token "${cleanToken}".`;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new BindAbortedError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new BindAbortedError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Sequentially issues bounded wait bursts until the bind token is fulfilled,
 * aborted (for example by an external native `tool-result`), times out, or fails.
 * Never spawns overlapping interval requests.
 */
export async function waitForBindToken<TWorkspace = BoundWorkspacePayload>(
  opts: WaitForBindTokenOptions<TWorkspace>,
): Promise<TWorkspace> {
  const burstMs = opts.burstMs ?? DEFAULT_BURST_MS;
  const maxWaitMs = opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const now = opts.now ?? (() => Date.now());

  if (!opts.token || !isValidBindToken(opts.token)) {
    throw new Error(
      `bind_token must be ${MIN_BIND_TOKEN_LEN} to ${MAX_BIND_TOKEN_LEN} URL-safe characters.`,
    );
  }
  if (burstMs <= 0 || maxWaitMs <= 0) {
    throw new RangeError("burstMs and maxWaitMs must be positive numbers.");
  }

  const controller = new AbortController();
  const externalSignal = opts.signal;

  const forwardAbort = (): void => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new BindAbortedError();
    }
    externalSignal.addEventListener("abort", forwardAbort, { once: true });
  }

  const deadline = now() + maxWaitMs;

  try {
    while (true) {
      if (controller.signal.aborted) {
        throw new BindAbortedError();
      }

      const remaining = deadline - now();
      if (remaining <= 0) {
        throw new BindTimeoutError();
      }

      const timeoutMs = Math.min(burstMs, remaining);
      let burstResult: BindWaitBurstResult<TWorkspace>;
      try {
        burstResult = await raceWithAbort(
          opts.callWaitTool(
            { bind_token: opts.token, timeout_ms: timeoutMs },
            controller.signal,
          ),
          controller.signal,
        );
      } catch (err) {
        if (controller.signal.aborted || err instanceof BindAbortedError) {
          throw new BindAbortedError();
        }
        throw err instanceof Error ? err : new Error(String(err));
      }

      if (controller.signal.aborted) {
        throw new BindAbortedError();
      }

      if (burstResult.status === "bound") {
        return burstResult.payload;
      }

      if (burstResult.status === "error") {
        throw new Error(burstResult.message || "Workspace connection failed.");
      }

      // status === "pending": loop sequentially for the next burst until deadline
    }
  } finally {
    externalSignal?.removeEventListener("abort", forwardAbort);
  }
}

function createLinkIcon(doc: Document): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "kit-icon");

  const path1 = doc.createElementNS(ns, "path");
  path1.setAttribute("d", "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71");
  const path2 = doc.createElementNS(ns, "path");
  path2.setAttribute("d", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71");

  svg.appendChild(path1);
  svg.appendChild(path2);
  return svg;
}

/**
 * Renders the Zone 3 Connect Workspace unbound card with a gesture-only
 * Connect Workspace button (or plain-text instruction when chat messaging is unavailable).
 */
export function createConnectWorkspaceView<TWorkspace = BoundWorkspacePayload>(
  opts: ConnectWorkspaceViewOptions<TWorkspace>,
): ConnectWorkspaceViewHandle<TWorkspace> {
  const doc = opts.document ?? document;
  let state: ConnectWorkspaceState = "idle";
  let canSendMessage = opts.canSendMessage;
  let activeAbort: AbortController | null = null;
  let boundDelivered = false;

  const card = doc.createElement("section");
  card.className = "kit-connect-card";
  card.setAttribute("aria-live", "polite");

  const header = doc.createElement("div");
  header.className = "kit-connect-header";
  header.appendChild(createLinkIcon(doc));

  const title = doc.createElement("h2");
  title.className = "kit-connect-title";
  title.textContent = "Connect Workspace";
  header.appendChild(title);
  card.appendChild(header);

  const desc = doc.createElement("p");
  desc.className = "kit-connect-description";
  card.appendChild(desc);

  const statusBox = doc.createElement("div");
  statusBox.className = "kit-status kit-status-error";
  statusBox.setAttribute("role", "status");
  statusBox.hidden = true;
  card.appendChild(statusBox);

  let actionsEl: HTMLDivElement | null = null;
  let connectBtn: HTMLButtonElement | null = null;

  const setError = (message: string): void => {
    state = "error";
    statusBox.textContent = message;
    statusBox.hidden = false;
    if (connectBtn) {
      connectBtn.disabled = false;
      connectBtn.textContent = "Connect Workspace";
    }
  };

  const clearError = (): void => {
    statusBox.textContent = "";
    statusBox.hidden = true;
  };

  const deliverBound = (payload: TWorkspace): void => {
    if (boundDelivered) {
      return;
    }
    boundDelivered = true;
    state = "bound";
    activeAbort?.abort();
    activeAbort = null;
    clearError();
    opts.onBound(payload);
  };

  const handleClick = async (): Promise<void> => {
    if (!canSendMessage || state === "connecting" || boundDelivered) {
      return;
    }
    if (!opts.sendMessage || !opts.callWaitTool) {
      setError(
        `Ask your assistant in chat to open this project in ${opts.appName}.`,
      );
      return;
    }

    clearError();
    state = "connecting";
    if (connectBtn) {
      connectBtn.disabled = true;
      connectBtn.textContent = "Connecting...";
    }

    const abortController = new AbortController();
    activeAbort = abortController;

    let token: string;
    let envelope: string;
    try {
      token = (opts.generateToken ?? generateBindToken)();
      envelope = formatConnectMessage(opts.appName, opts.entrypointTool, token);
    } catch (err) {
      activeAbort = null;
      setError(err instanceof Error ? err.message : String(err));
      return;
    }

    try {
      const sendRes = await opts.sendMessage(envelope);
      if (sendRes && sendRes.isError) {
        activeAbort = null;
        setError(
          "Could not send the connection request to chat. Retry or open the tool card in chat.",
        );
        return;
      }
    } catch (err) {
      activeAbort = null;
      setError(
        err instanceof Error
          ? `Could not send the connection request: ${err.message}`
          : "Could not send the connection request to chat.",
      );
      return;
    }

    try {
      const payload = await waitForBindToken<TWorkspace>({
        token,
        callWaitTool: opts.callWaitTool,
        burstMs: opts.burstMs,
        maxWaitMs: opts.maxWaitMs,
        signal: abortController.signal,
      });
      deliverBound(payload);
    } catch (err) {
      if (activeAbort === abortController) {
        activeAbort = null;
      }
      if (boundDelivered) {
        return;
      }
      if (err instanceof BindAbortedError) {
        state = "idle";
        if (connectBtn) {
          connectBtn.disabled = false;
          connectBtn.textContent = "Connect Workspace";
        }
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : "Workspace connection failed. Retry or open the tool card in chat.",
      );
    }
  };

  const renderCapability = (): void => {
    desc.textContent = canSendMessage
      ? `Connect ${opts.appName} to this conversation's active workspace.`
      : `Ask your assistant in chat to open this project in ${opts.appName}.`;

    if (canSendMessage) {
      if (!actionsEl || !connectBtn) {
        const actions = doc.createElement("div");
        actions.className = "kit-connect-actions";

        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "kit-btn kit-btn-primary";
        btn.textContent =
          state === "connecting" ? "Connecting..." : "Connect Workspace";
        btn.disabled = state === "connecting";
        btn.addEventListener("click", () => {
          void handleClick();
        });

        actions.appendChild(btn);
        card.appendChild(actions);
        actionsEl = actions;
        connectBtn = btn;
      }
    } else if (actionsEl) {
      actionsEl.remove();
      actionsEl = null;
      connectBtn = null;
    }
  };

  renderCapability();

  return {
    element: card,
    setCanSendMessage: (canSend: boolean) => {
      if (canSend === canSendMessage) {
        return;
      }
      canSendMessage = canSend;
      renderCapability();
    },
    notifyExternalBound: (payload: TWorkspace) => {
      deliverBound(payload);
    },
    cancel: () => {
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
      if (!boundDelivered) {
        state = "idle";
        clearError();
        if (connectBtn) {
          connectBtn.disabled = false;
          connectBtn.textContent = "Connect Workspace";
        }
      }
    },
    getState: () => state,
    destroy: () => {
      activeAbort?.abort();
      activeAbort = null;
      card.remove();
    },
  };
}
