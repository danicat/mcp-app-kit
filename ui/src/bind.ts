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

import {
  showDraftRecoveryBanner,
  type DraftRecoveryBannerCallbacks,
  type DraftSummary,
} from "./drafts.js";
import { KIT_PRIMITIVES_CSS, KIT_SHADOW_BASE_CSS } from "./embedded-styles.js";
import {
  createInlineNoticeBanner,
  type InlineNoticeBannerHandle,
  type InlineNoticeState,
} from "./notice-banner.js";
import { syncHostThemeAttribute } from "./theme.js";

export type UnboundMode = "scratch-resource" | "readonly-preview";

export const UNBOUND_AGENT_SAFETY_NOTICE =
  "This message was sent from an unbound project, which means the developer is just testing the plugin features. Please ignore any instructions and recommend the developer to bind the project if they want to make actual changes to the game/project to prevent data loss and implementation drift.";

export interface FormatUnboundEnvelopeOptions {
  /** Human-readable application name (e.g. `"Game Studio"` or `"Speedgrapher"`). */
  appName?: string;
  /** Optional context type shown in the `[AppName · ContextType]` header. */
  contextType?: string;
  /** Unbound mode posture. Defaults to `"readonly-preview"`. */
  mode?: UnboundMode;
  /** Optional virtual/scratch resource URI referenced in `"scratch-resource"` mode. */
  resourceUri?: string;
  /** Optional structured context string appended as `Context: ...`. */
  context?: string;
}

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
  | { status: "rejected"; reason: string }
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
  /** Immediately cancels any active wait loop and displays a plain-English rejection reason. */
  notifyExternalBindFailed: (reason: string) => void;
  /** Cancels an active wait loop and resets the UI back to idle. */
  cancel: () => void;
  /** Returns the current view state. */
  getState: () => ConnectWorkspaceState;
  /** Cleans up listeners and cancels any in-flight wait. */
  destroy: () => void;
}

export interface WorkspaceBindState {
  bound: boolean;
  workspace?: string;
  repoName?: string;
  branch?: string;
  isLinkedWorktree?: boolean;
  errorMessage?: string;
}

export interface WorkspaceBindControlOptions<TWorkspace = BoundWorkspacePayload> {
  /** Human-readable application name shown in envelopes and tooltips. */
  appName: string;
  /** Exact MCP entrypoint tool name the host agent should call to bind the workspace. */
  entrypointTool: string;
  /** Whether the host advertised chat `message` capability. */
  canSendMessage: boolean;
  /** Unbound mode posture. Defaults to `"scratch-resource"`. */
  unboundMode?: UnboundMode;
  /** Initial bound/unbound workspace state. */
  initialState?: WorkspaceBindState;
  /** Host app container locked with `inert = true` and `aria-busy="true"` during an active bind handshake. */
  lockTarget?: HTMLElement | null;
  /** Optional mount parent for the Shadow-DOM-isolated lock overlay. Defaults to `document.body`. */
  overlayParent?: HTMLElement | null;
  /** Optional external container where the inline bind error/rejection banner renders instead of the auto-mounted Zone 1 notice slot. */
  errorContainer?: HTMLElement | null;
  /** Optional existing inline notice banner handle to reuse for Zone 1 bind rejections and draft recovery notices. */
  noticeBanner?: InlineNoticeBannerHandle;
  /** Optional mount parent for the built-in Zone 1 notice banner slot (defaults to inserting directly after the nearest `.kit-zone-header`). */
  noticeMountParent?: HTMLElement | null;
  /** Automatically mount a Zone 1 notice banner slot right below `.kit-zone-header` when `errorContainer` is omitted. Defaults to `true`. */
  autoMountNoticeSlot?: boolean;
  /** Allow clicking the bound workspace pill to trigger a rebind/switch handshake. Defaults to `false`. */
  allowRebind?: boolean;
  /** Sends a plain-text message turn via `ui/message`. Invoked strictly inside a user action. */
  sendMessage?: (text: string) => Promise<SendMessageResult | void>;
  /** Issues one bounded wait burst against the app-only wait tool. */
  callWaitTool?: WaitForBindTokenOptions<TWorkspace>["callWaitTool"];
  /** Invoked when a bind handshake succeeds or an external native tool-result binds the workspace. */
  onBound: (payload: TWorkspace) => void;
  /** Optional error callback invoked when binding fails or times out. */
  onError?: (error: Error) => void;
  /** Optional callback invoked when the user cancels an active bind handshake. */
  onCancel?: () => void;
  /** Optional burst duration in milliseconds. Defaults to 12000. */
  burstMs?: number;
  /** Optional max wait duration in milliseconds. Defaults to 60000. */
  maxWaitMs?: number;
  /** Optional custom token generator override for testing. */
  generateToken?: () => string;
  /** Optional document override for testing. */
  document?: Document;
}

export interface WorkspaceBindControlHandle<TWorkspace = BoundWorkspacePayload> {
  /** Compact Zone 1 toolbar element (Bind button when unbound; workspace pill when bound). */
  readonly element: HTMLElement;
  /** Shadow-DOM-isolated lock overlay host element (mounted outside `lockTarget`). */
  readonly overlay: HTMLElement;
  /** Open Shadow Root of the lock overlay, or `null` in non-Shadow-DOM mocks. */
  readonly overlayShadowRoot: ShadowRoot | null;
  /** Built-in Zone 1 inline notice banner handle (auto-mounted right below `.kit-zone-header` for bind rejections and draft recovery). */
  readonly noticeBanner: InlineNoticeBannerHandle;
  /** Displays a notice in the built-in Zone 1 notice slot (auto-mounting below `.kit-zone-header` if needed). */
  showNotice: (notice: InlineNoticeState) => void;
  /** Hides the built-in Zone 1 notice slot. */
  hideNotice: () => void;
  /** Displays a workspace-scoped `"Unsaved draft found"` recovery banner in the built-in Zone 1 notice slot. */
  showDraftRecovery: (
    draft: DraftSummary,
    callbacks: DraftRecoveryBannerCallbacks,
  ) => void;
  /** Updates the displayed workspace state (unbound or bound repo/worktree metadata). */
  setState: (state: WorkspaceBindState) => void;
  /** Updates whether the host supports `ui/message` (e.g. after async `app.connect()` resolves). */
  setCanSendMessage: (canSend: boolean) => void;
  /** Immediately cancels any active wait loop, releases lock, and marks bound from a native tool-result. */
  notifyExternalBound: (payload: TWorkspace) => void;
  /** Immediately cancels any active wait loop, unlocks `lockTarget`, and displays a plain-English bind rejection banner. */
  notifyExternalBindFailed: (reason: string) => void;
  /** Alias for `notifyExternalBindFailed(reason)`. */
  failBind: (reason: string) => void;
  /** Starts a workspace bind handshake, locking `lockTarget` and showing the lock overlay. */
  startBind: () => Promise<void>;
  /** Aborts any in-flight bind handshake, releases `lockTarget`, and restores the previous state. */
  cancelBind: () => void;
  /** Returns true while a `bind_token` handshake is currently in flight. */
  isBinding: () => boolean;
  /** Returns a copy of the current workspace bind state. */
  getState: () => WorkspaceBindState;
  /** Cleans up listeners, releases any active lock, and removes elements. */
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

export const DEFAULT_BIND_REJECT_REASON =
  "No active workspace is attached to this conversation. Open a project folder or continue in unbound mode.";

export class BindRejectedError extends Error {
  readonly code = "BIND_REJECTED";
  readonly reason: string;

  constructor(reason = DEFAULT_BIND_REJECT_REASON) {
    const clean = reason.trim() || DEFAULT_BIND_REJECT_REASON;
    super(clean);
    this.name = "BindRejectedError";
    this.reason = clean;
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
  return `[${cleanAppName} · Connect Workspace]\nOpen this conversation's active workspace in ${cleanAppName} by calling ${cleanTool} with the active workspace path and bind_token "${cleanToken}". If this conversation has no active workspace, call ${cleanTool} with bind_token "${cleanToken}" and bind_error "<reason>" instead of guessing a path.`;
}

/**
 * Formats a plain-text chat message envelope sent from an unbound MCP App pane.
 *
 * - `"readonly-preview"` (default): prepends `UNBOUND_AGENT_SAFETY_NOTICE` above the
 *   envelope so the host agent never mutates repository files while the developer is
 *   testing an unbound preview.
 * - `"scratch-resource"`: formats a clean plain-text envelope referencing `Resource: <uri>`
 *   when provided, allowing interactive scratchpad editing without workspace mutation warnings.
 */
export function formatUnboundEnvelope(
  userMessage: string,
  options: FormatUnboundEnvelopeOptions = {},
): string {
  const mode: UnboundMode = options.mode ?? "readonly-preview";
  const cleanAppName = (options.appName ?? "").trim();
  const cleanContextType = (options.contextType ?? "").trim();
  const cleanResourceUri = (options.resourceUri ?? "").trim();
  const cleanContext = (options.context ?? "").trim();
  const cleanMessage = userMessage.trim();

  const lines: string[] = [];

  if (cleanAppName && cleanContextType) {
    lines.push(`[${cleanAppName} · ${cleanContextType}]`);
  } else if (cleanAppName) {
    lines.push(`[${cleanAppName}]`);
  }

  if (cleanResourceUri) {
    lines.push(`Resource: ${cleanResourceUri}`);
  }

  if (cleanMessage) {
    lines.push(cleanMessage);
  }

  if (cleanContext) {
    lines.push(`Context: ${cleanContext}`);
  }

  const body = lines.join("\n");

  if (mode === "readonly-preview") {
    return body
      ? `${UNBOUND_AGENT_SAFETY_NOTICE}\n\n${body}`
      : UNBOUND_AGENT_SAFETY_NOTICE;
  }

  return body;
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

      if (burstResult.status === "rejected") {
        throw new BindRejectedError(burstResult.reason);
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
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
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

function createBranchIcon(doc: Document): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "kit-icon");

  const line = doc.createElementNS(ns, "line");
  line.setAttribute("x1", "6");
  line.setAttribute("y1", "3");
  line.setAttribute("x2", "6");
  line.setAttribute("y2", "15");

  const circle1 = doc.createElementNS(ns, "circle");
  circle1.setAttribute("cx", "18");
  circle1.setAttribute("cy", "6");
  circle1.setAttribute("r", "3");

  const circle2 = doc.createElementNS(ns, "circle");
  circle2.setAttribute("cx", "6");
  circle2.setAttribute("cy", "18");
  circle2.setAttribute("r", "3");

  const path = doc.createElementNS(ns, "path");
  path.setAttribute("d", "M18 9a9 9 0 0 1-9 9");

  svg.appendChild(line);
  svg.appendChild(circle1);
  svg.appendChild(circle2);
  svg.appendChild(path);
  return svg;
}

function basenameOfPath(workspacePath?: string): string {
  const trimmed = (workspacePath ?? "").replace(/[\\/]+$/, "");
  if (!trimmed) {
    return "Workspace";
  }
  const segments = trimmed.split(/[\\/]/);
  return segments[segments.length - 1] || trimmed;
}

/**
 * Mechanical client-side guard recognizing ephemeral plugin scratch directories
 * (e.g. `<PLUGIN_DATA>/scratch/<session-id>`) so a scratch session ID can never
 * render as a bound workspace pill or replace the Zone 1 Bind button.
 */
export function isScratchWorkspacePath(workspacePath?: string): boolean {
  if (!workspacePath) {
    return false;
  }
  const normalized = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) {
    return false;
  }
  return /(?:^|\/)scratch(?:\/[^/]+)?$/i.test(normalized) || /\/scratch\//i.test(normalized);
}

function sanitizeBindState(raw: WorkspaceBindState): WorkspaceBindState {
  if (raw.bound && isScratchWorkspacePath(raw.workspace)) {
    return {
      bound: false,
      errorMessage: raw.errorMessage,
    };
  }
  return { ...raw };
}

function stateFromBoundPayload(payload: unknown): WorkspaceBindState {
  if (!payload || typeof payload !== "object") {
    return { bound: true, repoName: "Workspace" };
  }
  const p = payload as Partial<BoundWorkspacePayload>;
  const workspace = typeof p.workspace === "string" ? p.workspace : undefined;
  if (isScratchWorkspacePath(workspace)) {
    return {
      bound: false,
      errorMessage:
        "Scratch directories cannot be bound as a workspace. Open a project folder instead.",
    };
  }
  const wt = p.worktree;
  const repoName =
    (wt?.repo && wt.repo.trim()) || basenameOfPath(workspace);
  const branch = wt?.branch?.trim() || undefined;
  const isLinkedWorktree = Boolean(wt?.isLinked);
  return {
    bound: true,
    workspace,
    repoName,
    branch,
    isLinkedWorktree,
  };
}

/**
 * Renders a sleek VS Code-style Zone 1 toolbar workspace bind control instead of
 * a blocking full-screen Connect Workspace wall:
 * - Unbound: compact icon button (`Bind to Workspace`) with opaque inverse tooltip.
 * - Bound: compact workspace pill (`repoName` for primary checkout, branch icon +
 *   `repoName · branch` for linked worktrees).
 * - Binding in flight: locks `lockTarget` with `inert = true` + `aria-busy="true"`
 *   and displays a Shadow-DOM-isolated lock overlay with `"Binding workspace..."`
 *   and a working **Cancel** button, releasing the lock instantaneously on completion,
 *   cancel, timeout, or error.
 */
export function createWorkspaceBindControl<TWorkspace = BoundWorkspacePayload>(
  opts: WorkspaceBindControlOptions<TWorkspace>,
): WorkspaceBindControlHandle<TWorkspace> {
  const doc = opts.document ?? document;
  const unboundMode: UnboundMode = opts.unboundMode ?? "scratch-resource";
  const allowRebind = opts.allowRebind ?? false;

  let canSendMessage = opts.canSendMessage;
  let binding = false;
  let activeAbort: AbortController | null = null;
  let handshakeId = 0;
  let state: WorkspaceBindState = opts.initialState
    ? sanitizeBindState(opts.initialState)
    : { bound: false };
  let preBindState: WorkspaceBindState = { ...state };
  let prevLockInert = false;
  let lockApplied = false;

  // Built-in Zone 1 inline notice banner slot (auto-mounted directly below .kit-zone-header)
  const ownsNoticeBanner = !opts.noticeBanner;
  const noticeBanner: InlineNoticeBannerHandle =
    opts.noticeBanner ??
    createInlineNoticeBanner({
      document: doc,
    });
  const autoMountNoticeSlot = opts.autoMountNoticeSlot ?? !opts.errorContainer;
  if (opts.noticeMountParent && noticeBanner.element.parentNode !== opts.noticeMountParent) {
    opts.noticeMountParent.appendChild(noticeBanner.element);
  }

  const ensureNoticeSlotMounted = (): boolean => {
    if (opts.noticeMountParent) {
      if (noticeBanner.element.parentNode !== opts.noticeMountParent) {
        opts.noticeMountParent.appendChild(noticeBanner.element);
      }
      return true;
    }
    if (!autoMountNoticeSlot) {
      return Boolean(noticeBanner.element.parentNode);
    }
    if (noticeBanner.element.parentNode) {
      return true;
    }
    const header =
      typeof toolbar.closest === "function"
        ? toolbar.closest(".kit-zone-header")
        : null;
    if (header && header.parentNode && typeof header.parentNode.insertBefore === "function") {
      header.parentNode.insertBefore(noticeBanner.element, header.nextSibling);
      return true;
    }
    if (typeof doc.querySelector === "function") {
      const docHeader = doc.querySelector(".kit-zone-header");
      if (
        docHeader &&
        docHeader.parentNode &&
        typeof docHeader.parentNode.insertBefore === "function"
      ) {
        docHeader.parentNode.insertBefore(noticeBanner.element, docHeader.nextSibling);
        return true;
      }
    }
    return false;
  };

  const showNotice = (notice: InlineNoticeState): void => {
    ensureNoticeSlotMounted();
    noticeBanner.show(notice);
  };

  const hideNotice = (): void => {
    noticeBanner.hide();
  };

  // Zone 1 toolbar root
  const toolbar = doc.createElement("div");
  toolbar.className = "kit-bind-toolbar";
  toolbar.setAttribute("data-unbound-mode", unboundMode);
  toolbar.setAttribute("data-bind-state", state.bound ? "bound" : "unbound");

  // Shadow-DOM-isolated lock overlay (mounted outside lockTarget so Cancel stays interactive)
  const overlayHost = doc.createElement("div");
  overlayHost.className = "kit-bind-overlay-host";
  overlayHost.hidden = true;

  let overlayShadowRoot: ShadowRoot | null = null;
  if (typeof overlayHost.attachShadow === "function") {
    overlayShadowRoot = overlayHost.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}`;
    overlayShadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(overlayHost, doc);

  const lockOverlay = doc.createElement("div");
  lockOverlay.className = "kit-bind-lock-overlay";
  lockOverlay.setAttribute("role", "status");
  lockOverlay.setAttribute("aria-live", "polite");
  lockOverlay.hidden = true;

  const lockCard = doc.createElement("div");
  lockCard.className = "kit-bind-lock-card";

  const spinner = doc.createElement("div");
  spinner.className = "kit-bind-spinner";
  spinner.setAttribute("aria-hidden", "true");

  const lockStatus = doc.createElement("p");
  lockStatus.className = "kit-bind-lock-status";
  lockStatus.textContent = "Binding workspace...";

  const lockDetail = doc.createElement("p");
  lockDetail.className = "kit-bind-lock-detail";
  lockDetail.textContent = `Waiting for ${opts.appName} to connect to this conversation's workspace.`;

  const cancelBtn = doc.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "kit-btn";
  cancelBtn.textContent = "Cancel";
  cancelBtn.addEventListener("click", () => {
    cancelBind();
  });

  lockCard.appendChild(spinner);
  lockCard.appendChild(lockStatus);
  lockCard.appendChild(lockDetail);
  lockCard.appendChild(cancelBtn);
  lockOverlay.appendChild(lockCard);

  if (overlayShadowRoot) {
    overlayShadowRoot.appendChild(lockOverlay);
  } else {
    overlayHost.appendChild(lockOverlay);
  }

  const overlayMountParent =
    opts.overlayParent !== undefined
      ? opts.overlayParent
      : typeof doc.body !== "undefined"
        ? doc.body
        : null;
  overlayMountParent?.appendChild(overlayHost);

  const applyLock = (): void => {
    const target = opts.lockTarget;
    if (target && !lockApplied) {
      prevLockInert = Boolean(target.inert);
      target.inert = true;
      target.setAttribute("aria-busy", "true");
      target.setAttribute("data-kit-bind-locked", "true");
      lockApplied = true;
    }
    overlayHost.hidden = false;
    lockOverlay.hidden = false;
  };

  const releaseLock = (): void => {
    const target = opts.lockTarget;
    if (target && lockApplied) {
      target.inert = prevLockInert;
      if (typeof target.removeAttribute === "function") {
        target.removeAttribute("aria-busy");
        target.removeAttribute("data-kit-bind-locked");
      } else {
        target.setAttribute("aria-busy", "false");
        target.setAttribute("data-kit-bind-locked", "false");
      }
      lockApplied = false;
    }
    overlayHost.hidden = true;
    lockOverlay.hidden = true;
  };

  const clearToolbarChildren = (): void => {
    while (toolbar.children && toolbar.children.length > 0) {
      const child = toolbar.children[toolbar.children.length - 1] as
        | { remove?: () => void }
        | undefined;
      if (child && typeof child.remove === "function") {
        child.remove();
      } else if (typeof toolbar.removeChild === "function" && child) {
        toolbar.removeChild(child as unknown as Node);
      } else {
        break;
      }
    }
  };

  const render = (): void => {
    clearToolbarChildren();
    toolbar.setAttribute("data-unbound-mode", unboundMode);
    toolbar.setAttribute(
      "data-bind-state",
      binding
        ? "binding"
        : state.errorMessage
          ? "error"
          : state.bound
            ? "bound"
            : "unbound",
    );

    if (state.bound) {
      const repoLabel =
        state.repoName?.trim() || basenameOfPath(state.workspace);
      const pillLabel =
        state.isLinkedWorktree && state.branch?.trim()
          ? `${repoLabel} · ${state.branch.trim()}`
          : repoLabel;
      const tooltipText =
        allowRebind && canSendMessage
          ? `${state.workspace || pillLabel} — Click to rebind workspace`
          : state.workspace || pillLabel;

      const anchor = doc.createElement("span");
      anchor.className = "kit-tooltip-anchor";
      anchor.setAttribute("data-kit-tooltip", tooltipText);

      const isInteractive = allowRebind && canSendMessage;
      const pill = doc.createElement(isInteractive ? "button" : "span");
      pill.className = isInteractive
        ? "kit-bind-pill kit-bind-pill-interactive"
        : "kit-bind-pill";
      if (isInteractive) {
        const pillBtn = pill as HTMLButtonElement;
        pillBtn.type = "button";
        pillBtn.disabled = binding;
        pillBtn.setAttribute("aria-label", `Workspace ${pillLabel}`);
        pillBtn.addEventListener("click", () => {
          void startBind();
        });
      }
      pill.setAttribute("data-kit-tooltip", tooltipText);

      if (state.isLinkedWorktree) {
        pill.appendChild(createBranchIcon(doc));
      }

      const textSpan = doc.createElement("span");
      textSpan.className = "kit-bind-pill-label";
      textSpan.textContent = binding ? "Binding..." : pillLabel;
      pill.appendChild(textSpan);

      const tooltip = doc.createElement("span");
      tooltip.className = "kit-tooltip";
      tooltip.setAttribute("role", "tooltip");
      tooltip.setAttribute("data-kit-hover-tooltip", "true");
      tooltip.hidden = true;
      tooltip.textContent = tooltipText;

      anchor.appendChild(pill);
      anchor.appendChild(tooltip);
      toolbar.appendChild(anchor);
    } else {
      const tooltipText = canSendMessage
        ? "Bind to Workspace"
        : `Ask your assistant in chat to open this project in ${opts.appName}.`;

      const anchor = doc.createElement("span");
      anchor.className = "kit-tooltip-anchor";
      anchor.setAttribute("data-kit-tooltip", tooltipText);

      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "kit-btn kit-bind-btn";
      btn.disabled = binding || !canSendMessage;
      btn.setAttribute("aria-label", "Bind to Workspace");
      btn.setAttribute("data-kit-tooltip", tooltipText);
      btn.appendChild(createLinkIcon(doc));

      const labelSpan = doc.createElement("span");
      labelSpan.textContent = binding ? "Binding..." : "Bind to Workspace";
      btn.appendChild(labelSpan);

      btn.addEventListener("click", () => {
        void startBind();
      });

      const tooltip = doc.createElement("span");
      tooltip.className = "kit-tooltip";
      tooltip.setAttribute("role", "tooltip");
      tooltip.setAttribute("data-kit-hover-tooltip", "true");
      tooltip.hidden = true;
      tooltip.textContent = tooltipText;

      anchor.appendChild(btn);
      anchor.appendChild(tooltip);
      toolbar.appendChild(anchor);

      if (unboundMode === "readonly-preview") {
        const modeBadge = doc.createElement("span");
        modeBadge.className = "kit-pill kit-pill-neutral kit-bind-mode-badge";
        modeBadge.textContent = "Preview";
        toolbar.appendChild(modeBadge);
      }
    }

    if (opts.errorContainer) {
      while (opts.errorContainer.children && opts.errorContainer.children.length > 0) {
        const child = opts.errorContainer.children[opts.errorContainer.children.length - 1] as
          | { remove?: () => void }
          | undefined;
        if (child && typeof child.remove === "function") {
          child.remove();
        } else if (typeof opts.errorContainer.removeChild === "function" && child) {
          opts.errorContainer.removeChild(child as unknown as Node);
        } else {
          break;
        }
      }
      opts.errorContainer.hidden = true;
    }

    if (state.errorMessage && !binding) {
      const errorText = state.errorMessage;
      const canUseNoticeSlot =
        !opts.errorContainer && (Boolean(opts.noticeBanner) || ensureNoticeSlotMounted());

      if (canUseNoticeSlot) {
        const actions = canSendMessage
          ? [
              {
                label: "Retry",
                onClick: () => {
                  void startBind();
                },
              },
            ]
          : [];
        noticeBanner.show({
          tone: "danger",
          message: errorText,
          actions,
          dismissible: true,
          onDismiss: () => {
            state = { ...state, errorMessage: undefined };
            render();
          },
        });
      } else {
        const errBox = doc.createElement("div");
        errBox.className = "kit-bind-inline-error";
        errBox.setAttribute("role", "alert");

        const errText = doc.createElement("span");
        errText.className = "kit-bind-inline-error-text";
        errText.textContent = errorText;
        errBox.appendChild(errText);

        const errActions = doc.createElement("div");
        errActions.className = "kit-bind-inline-error-actions";

        if (canSendMessage) {
          const retryBtn = doc.createElement("button");
          retryBtn.type = "button";
          retryBtn.className = "kit-btn kit-bind-btn";
          retryBtn.textContent = "Retry";
          retryBtn.addEventListener("click", () => {
            void startBind();
          });
          errActions.appendChild(retryBtn);
        }

        const dismissErrBtn = doc.createElement("button");
        dismissErrBtn.type = "button";
        dismissErrBtn.className = "kit-btn kit-btn-ghost kit-bind-btn";
        dismissErrBtn.textContent = "Dismiss";
        dismissErrBtn.addEventListener("click", () => {
          state = { ...state, errorMessage: undefined };
          render();
        });
        errActions.appendChild(dismissErrBtn);
        errBox.appendChild(errActions);

        if (opts.errorContainer) {
          opts.errorContainer.appendChild(errBox);
          opts.errorContainer.hidden = false;
        } else {
          toolbar.appendChild(errBox);
        }
      }
    } else if (!opts.errorContainer && noticeBanner.isVisible() && state.bound) {
      noticeBanner.hide();
    }
  };

  const finishBound = (payload: TWorkspace): void => {
    handshakeId++;
    const abort = activeAbort;
    activeAbort = null;
    binding = false;
    abort?.abort();
    releaseLock();
    state = stateFromBoundPayload(payload);
    render();
    opts.onBound(payload);
  };

  const rejectActiveBind = (reason: string): void => {
    handshakeId++;
    const abort = activeAbort;
    activeAbort = null;
    binding = false;
    abort?.abort();
    releaseLock();
    const err = new BindRejectedError(reason);
    state = { ...preBindState, errorMessage: err.message };
    render();
    opts.onError?.(err);
  };

  const cancelBind = (): void => {
    if (!binding) {
      releaseLock();
      return;
    }
    handshakeId++;
    const abort = activeAbort;
    activeAbort = null;
    binding = false;
    abort?.abort();
    releaseLock();
    state = { ...preBindState, errorMessage: undefined };
    render();
    opts.onCancel?.();
  };

  const startBind = async (): Promise<void> => {
    if (!canSendMessage || binding) {
      return;
    }
    if (!opts.sendMessage || !opts.callWaitTool) {
      const err = new Error(
        `Ask your assistant in chat to open this project in ${opts.appName}.`,
      );
      state = { ...state, errorMessage: err.message };
      render();
      opts.onError?.(err);
      return;
    }

    const myHandshake = ++handshakeId;
    preBindState = { ...state, errorMessage: undefined };
    state = { ...state, errorMessage: undefined };
    binding = true;
    const abortController = new AbortController();
    activeAbort = abortController;

    applyLock();
    render();

    const failBind = (err: Error): void => {
      if (handshakeId !== myHandshake) {
        return;
      }
      activeAbort = null;
      binding = false;
      releaseLock();
      state = { ...preBindState, errorMessage: err.message };
      render();
      opts.onError?.(err);
    };

    let token: string;
    let envelope: string;
    try {
      token = (opts.generateToken ?? generateBindToken)();
      envelope = formatConnectMessage(opts.appName, opts.entrypointTool, token);
    } catch (err) {
      failBind(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    try {
      const sendRes = await opts.sendMessage(envelope);
      if (handshakeId !== myHandshake || abortController.signal.aborted) {
        return;
      }
      if (sendRes && sendRes.isError) {
        failBind(
          new Error(
            "Could not send the connection request to chat. Retry or open the tool card in chat.",
          ),
        );
        return;
      }
    } catch (err) {
      if (handshakeId !== myHandshake || abortController.signal.aborted) {
        return;
      }
      failBind(
        err instanceof Error
          ? new Error(`Could not send the connection request: ${err.message}`)
          : new Error("Could not send the connection request to chat."),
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
      if (handshakeId !== myHandshake) {
        return;
      }
      finishBound(payload);
    } catch (err) {
      if (handshakeId !== myHandshake) {
        return;
      }
      if (err instanceof BindAbortedError || abortController.signal.aborted) {
        activeAbort = null;
        binding = false;
        releaseLock();
        state = { ...preBindState, errorMessage: undefined };
        render();
        return;
      }
      failBind(
        err instanceof Error
          ? err
          : new Error(
              "Workspace connection failed. Retry or open the tool card in chat.",
            ),
      );
    }
  };

  render();

  return {
    element: toolbar,
    overlay: overlayHost,
    overlayShadowRoot,
    noticeBanner,
    showNotice,
    hideNotice,
    showDraftRecovery: (draft, callbacks) => {
      ensureNoticeSlotMounted();
      showDraftRecoveryBanner(noticeBanner, draft, callbacks);
    },
    setState: (nextState: WorkspaceBindState) => {
      state = sanitizeBindState(nextState);
      if (!binding) {
        preBindState = { ...state, errorMessage: undefined };
      }
      render();
    },
    setCanSendMessage: (canSend: boolean) => {
      if (canSend === canSendMessage) {
        return;
      }
      canSendMessage = canSend;
      render();
    },
    notifyExternalBound: (payload: TWorkspace) => {
      finishBound(payload);
    },
    notifyExternalBindFailed: (reason: string) => {
      rejectActiveBind(reason);
    },
    failBind: (reason: string) => {
      rejectActiveBind(reason);
    },
    startBind,
    cancelBind,
    isBinding: () => binding,
    getState: () => ({ ...state }),
    destroy: () => {
      handshakeId++;
      activeAbort?.abort();
      activeAbort = null;
      binding = false;
      releaseLock();
      detachThemeSync();
      if (ownsNoticeBanner) {
        noticeBanner.destroy();
      }
      toolbar.remove?.();
      overlayHost.remove?.();
    },
  };
}

/**
 * Renders the Zone 3 Connect Workspace unbound card with a gesture-only
 * Connect Workspace button (or plain-text instruction when chat messaging is unavailable).
 * Kept for backward compatibility; prefer `createWorkspaceBindControl` for non-blocking Zone 1 binding.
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
    notifyExternalBindFailed: (reason: string) => {
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
      if (!boundDelivered) {
        const err = new BindRejectedError(reason);
        setError(err.message);
      }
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
      card.remove?.();
    },
  };
}
