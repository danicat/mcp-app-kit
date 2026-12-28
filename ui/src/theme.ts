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

export type ThemeMode = "light" | "dark";

export type ThemePreference = "system" | "light" | "dark";

export type HostStyleVariables = Readonly<Record<string, string | undefined>>;

export interface HostContextLike {
  theme?: ThemeMode;
  styles?: {
    variables?: HostStyleVariables;
    css?: {
      fonts?: string;
      [key: string]: string | undefined;
    };
  };
}

/**
 * Minimal structural interface compatible with `@modelcontextprotocol/ext-apps` `App`.
 */
export interface HostAppLike<TContext extends HostContextLike = HostContextLike> {
  connect?: () => Promise<void>;
  getHostContext?: () => TContext | undefined;
  onhostcontextchanged?: ((params: TContext) => void) | undefined;
  addEventListener?: (
    event: "hostcontextchanged",
    handler: (params: TContext) => void,
  ) => void;
  removeEventListener?: (
    event: "hostcontextchanged",
    handler: (params: TContext) => void,
  ) => void;
}

export interface BindThemeOptions {
  /** Target element for `data-theme`, `color-scheme`, and CSS variables. Defaults to `document.documentElement`. */
  root?: HTMLElement | null;
  /** Skip calling `app.connect()` when the caller handles connection separately. */
  skipConnect?: boolean;
  /** Initial theme preference (`"system"` follows host tokens; `"light"`/`"dark"` isolate from host color tokens). Defaults to `"system"`. */
  themePreference?: ThemePreference;
  /** Optional live preference getter consulted on every host context update (takes precedence over internal state). */
  getThemePreference?: () => ThemePreference;
  /** Optional fallback mode used in `"system"` mode when the host provides no `theme` value. */
  fallbackTheme?: ThemeMode;
  /** Optional callback invoked whenever host context updates arrive. */
  onChange?: (ctx: HostContextLike) => void;
}

export interface ApplyThemePreferenceOptions {
  /** Target element for `data-theme`, `color-scheme`, and CSS variables. Defaults to `document.documentElement`. */
  root?: HTMLElement | null;
  /** Most recent host context to apply when `preference === "system"`. Ignored under explicit `"light"` or `"dark"`. */
  hostContext?: HostContextLike | null;
  /** Optional fallback mode used in `"system"` mode when `hostContext?.theme` is absent. */
  fallbackTheme?: ThemeMode;
}

/**
 * Callable cleanup handle returned by `connectAndBindTheme`.
 * Calling it detaches the `hostcontextchanged` listener (backwards-compatible with `() => void`).
 */
export interface ThemeBindingHandle {
  (): void;
  /**
   * Switch between `"system"` (replays cached host context tokens and host CSS)
   * and explicit `"light"` / `"dark"` (strips prior host inline `--color-*` variables and ignores host tokens).
   */
  setPreference(preference: ThemePreference): void;
  /** Returns the active theme preference. */
  getPreference(): ThemePreference;
  /** Returns the most recently observed host context, if any. */
  getLastHostContext(): HostContextLike | undefined;
}

const HOST_FONTS_STYLE_ATTR = "data-kit-host-fonts";
const HOST_CSS_STYLE_ATTR = "data-kit-host-css";
const EXT_APPS_HOST_FONTS_ID = "__mcp-host-fonts";

/**
 * Standard MCP host `--color-*` custom properties stripped on explicit Light/Dark overrides
 * even on lightweight mock root elements whose `style` does not expose `length`/`item()`.
 */
const STANDARD_HOST_COLOR_VARIABLES: readonly string[] = [
  "--color-background-primary",
  "--color-background-secondary",
  "--color-background-tertiary",
  "--color-background-inverse",
  "--color-background-ghost",
  "--color-background-info",
  "--color-background-danger",
  "--color-background-success",
  "--color-background-warning",
  "--color-background-disabled",
  "--color-text-primary",
  "--color-text-secondary",
  "--color-text-tertiary",
  "--color-text-inverse",
  "--color-text-ghost",
  "--color-text-info",
  "--color-text-danger",
  "--color-text-success",
  "--color-text-warning",
  "--color-text-disabled",
  "--color-border-primary",
  "--color-border-secondary",
  "--color-border-tertiary",
  "--color-border-inverse",
  "--color-border-ghost",
  "--color-border-info",
  "--color-border-danger",
  "--color-border-success",
  "--color-border-warning",
  "--color-border-disabled",
  "--color-ring-primary",
  "--color-ring-secondary",
  "--color-ring-inverse",
  "--color-ring-info",
  "--color-ring-danger",
  "--color-ring-success",
  "--color-ring-warning",
];

const STANDARD_HOST_SHADOW_VARIABLES: readonly string[] = [
  "--shadow-hairline",
  "--shadow-sm",
  "--shadow-md",
  "--shadow-lg",
];

const appliedHostVarsByRoot = new WeakMap<HTMLElement, Set<string>>();

function resolveRoot(root?: HTMLElement | null): HTMLElement | null {
  if (root !== undefined) {
    return root;
  }
  if (typeof document !== "undefined" && document.documentElement) {
    return document.documentElement;
  }
  return null;
}

function resolveDocumentForRoot(target?: HTMLElement | null): Document | null {
  if (target && target.ownerDocument) {
    return target.ownerDocument;
  }
  if (typeof document !== "undefined") {
    return document;
  }
  return null;
}

function normalizeThemePreference(value?: string | null): ThemePreference {
  if (value === "light" || value === "dark") {
    return value;
  }
  return "system";
}

function removeStyleNode(node: Element | null): void {
  if (!node) {
    return;
  }
  if (typeof node.remove === "function") {
    node.remove();
  } else if (node.parentNode) {
    node.parentNode.removeChild(node);
  }
}

function removeHostStyles(target?: HTMLElement | null): void {
  const doc = resolveDocumentForRoot(target);
  if (!doc) {
    return;
  }
  if (doc.head && typeof doc.head.querySelector === "function") {
    removeStyleNode(doc.head.querySelector(`style[${HOST_FONTS_STYLE_ATTR}]`));
    removeStyleNode(doc.head.querySelector(`style[${HOST_CSS_STYLE_ATTR}]`));
  }
  if (typeof doc.getElementById === "function") {
    removeStyleNode(doc.getElementById(EXT_APPS_HOST_FONTS_ID));
  }
}

/**
 * Strips all previously applied host inline CSS custom properties, any inline `--color-*`
 * or `--shadow-*` properties on `root.style`, and any host `<style>` tags injected from
 * `ctx.styles.css` (including `@modelcontextprotocol/ext-apps` `#__mcp-host-fonts`).
 */
export function clearHostThemeVariables(root?: HTMLElement | null): void {
  const target = resolveRoot(root);
  if (!target) {
    return;
  }

  const tracked = appliedHostVarsByRoot.get(target);
  if (tracked) {
    for (const key of tracked) {
      target.style.removeProperty(key);
    }
    tracked.clear();
  }

  // Scan live CSSStyleDeclaration for any externally injected `--color-*` or `--shadow-*` inline properties.
  const styleObj = target.style as CSSStyleDeclaration & {
    length?: number;
    item?: (index: number) => string;
  };
  if (typeof styleObj.length === "number" && typeof styleObj.item === "function") {
    const propsToRemove: string[] = [];
    for (let i = 0; i < styleObj.length; i++) {
      const prop = styleObj.item(i);
      if (prop && (prop.startsWith("--color-") || prop.startsWith("--shadow-"))) {
        propsToRemove.push(prop);
      }
    }
    for (const prop of propsToRemove) {
      target.style.removeProperty(prop);
    }
  }
  // Always strip known standard host color & shadow variables as well (covers JSDOM/mock styles
  // whose length/item() implementation does not enumerate `--*` custom properties).
  for (const prop of STANDARD_HOST_COLOR_VARIABLES) {
    target.style.removeProperty(prop);
  }
  for (const prop of STANDARD_HOST_SHADOW_VARIABLES) {
    target.style.removeProperty(prop);
  }

  removeHostStyles(target);
}

/**
 * Mirrors `data-theme` from `doc.documentElement` onto a Shadow DOM host element
 * immediately and whenever `documentElement` changes via `MutationObserver`.
 * Returns a cleanup callback that disconnects the observer.
 */
export function syncHostThemeAttribute(
  host: HTMLElement,
  doc?: Document,
): () => void {
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  const rootEl = targetDoc?.documentElement ?? null;
  if (!rootEl || typeof rootEl.getAttribute !== "function") {
    return () => {};
  }

  const sync = (): void => {
    const mode = rootEl.getAttribute("data-theme");
    if (mode === "light" || mode === "dark") {
      host.setAttribute("data-theme", mode);
    } else if (typeof host.removeAttribute === "function") {
      host.removeAttribute("data-theme");
    }
  };

  sync();

  if (typeof MutationObserver !== "function") {
    return () => {};
  }

  try {
    const observer = new MutationObserver(() => {
      sync();
    });
    observer.observe(rootEl, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      observer.disconnect();
    };
  } catch {
    // Non-DOM mock element in unit tests cannot be observed by native MutationObserver.
    return () => {};
  }
}

/**
 * Apply explicit Light or Dark theme mode (`data-theme` + `color-scheme`) and
 * optional host-provided CSS custom properties to the target root element.
 *
 * When `variables` is omitted (`undefined`), this acts as an explicit Light/Dark override:
 * all prior host inline `--color-*` (and tracked host) variables and host font CSS are stripped
 * from the root element so opposite-theme host tokens cannot bleed into the UI.
 */
export function applyTheme(
  theme?: ThemeMode,
  variables?: HostStyleVariables,
  root?: HTMLElement | null,
): void {
  const target = resolveRoot(root);
  if (!target) {
    return;
  }

  const isExplicitOverride =
    (variables === undefined || Object.keys(variables).length === 0) &&
    (theme === "light" || theme === "dark");
  if (isExplicitOverride) {
    clearHostThemeVariables(target);
  }

  if (theme === "light" || theme === "dark") {
    target.setAttribute("data-theme", theme);
    target.style.colorScheme = theme;
  }

  if (variables) {
    let tracked = appliedHostVarsByRoot.get(target);
    if (!tracked) {
      tracked = new Set<string>();
      appliedHostVarsByRoot.set(target, tracked);
    }
    for (const [key, value] of Object.entries(variables)) {
      if (!key.startsWith("--")) {
        continue;
      }
      if (typeof value === "string" && value.length > 0) {
        target.style.setProperty(key, value);
        tracked.add(key);
      } else if (value === "") {
        target.style.removeProperty(key);
        tracked.delete(key);
      }
    }
  }
}

/**
 * Apply all host CSS blocks (`ctx.styles.css`, including `fonts`) into a single deduplicated
 * `<style>` tag in `System` mode. Cleared automatically on explicit Light/Dark overrides.
 */
function applyHostCssIfPresent(
  cssBlocks?: Readonly<Record<string, string | undefined>>,
  target?: HTMLElement | null,
): void {
  const doc = resolveDocumentForRoot(target);
  if (!doc || !doc.head) {
    return;
  }
  const chunks: string[] = [];
  if (cssBlocks) {
    if (typeof cssBlocks.fonts === "string" && cssBlocks.fonts.trim().length > 0) {
      chunks.push(cssBlocks.fonts);
    }
    for (const key of Object.keys(cssBlocks).sort()) {
      if (key === "fonts") {
        continue;
      }
      const val = cssBlocks[key];
      if (typeof val === "string" && val.trim().length > 0) {
        chunks.push(val);
      }
    }
  }
  const combinedCss = chunks.join("\n");
  if (!combinedCss) {
    removeHostStyles(target);
    return;
  }
  const existing = doc.head.querySelector(`style[${HOST_FONTS_STYLE_ATTR}]`);
  if (existing) {
    if (existing.textContent !== combinedCss) {
      existing.textContent = combinedCss;
    }
    return;
  }
  const style = doc.createElement("style");
  style.setAttribute(HOST_FONTS_STYLE_ATTR, "true");
  style.setAttribute(HOST_CSS_STYLE_ATTR, "true");
  style.textContent = combinedCss;
  doc.head.appendChild(style);
}

/**
 * Apply theme, style variables, and optional font CSS from an MCP host context object.
 *
 * When `preference` is `"light"` or `"dark"`, incoming host color tokens and host CSS are
 * ignored and any previously applied host inline `--color-*` variables are stripped from `:root`.
 * Host theme variables and CSS are applied strictly when `preference === "system"`.
 */
export function applyHostContext(
  ctx?: HostContextLike | null,
  root?: HTMLElement | null,
  preference: ThemePreference = "system",
): void {
  const target = resolveRoot(root);
  if (!target) {
    return;
  }

  const pref = normalizeThemePreference(preference);
  if (pref === "light" || pref === "dark") {
    clearHostThemeVariables(target);
    target.setAttribute("data-theme", pref);
    target.style.colorScheme = pref;
    return;
  }

  if (!ctx) {
    return;
  }

  // Partial host context deltas (e.g., containerDimensions / displayMode on resize)
  // that omit both theme and styles must not wipe out already-applied host tokens.
  if (ctx.theme === undefined && ctx.styles === undefined) {
    return;
  }

  // Clear previously tracked host vars so removed tokens do not linger across updates.
  clearHostThemeVariables(target);
  applyTheme(ctx.theme, ctx.styles?.variables ?? {}, target);
  applyHostCssIfPresent(ctx.styles?.css, target);
}

/**
 * Apply a user theme preference (`"system"` | `"light"` | `"dark"`).
 * - `"light"` / `"dark"`: strips all prior host inline `--color-*` variables and host CSS,
 *   sets explicit `data-theme` and `color-scheme`, and ignores `hostContext`.
 * - `"system"`: applies `hostContext` when provided, or falls back to `fallbackTheme` / OS media query.
 */
export function applyThemePreference(
  preference: ThemePreference,
  opts: ApplyThemePreferenceOptions = {},
): void {
  const target = resolveRoot(opts.root);
  if (!target) {
    return;
  }

  const pref = normalizeThemePreference(preference);
  if (pref === "light" || pref === "dark") {
    clearHostThemeVariables(target);
    target.setAttribute("data-theme", pref);
    target.style.colorScheme = pref;
    return;
  }

  if (opts.hostContext) {
    applyHostContext(opts.hostContext, target, "system");
    if (opts.hostContext.theme !== "light" && opts.hostContext.theme !== "dark") {
      if (opts.fallbackTheme === "light" || opts.fallbackTheme === "dark") {
        target.setAttribute("data-theme", opts.fallbackTheme);
        target.style.colorScheme = opts.fallbackTheme;
      } else {
        target.removeAttribute("data-theme");
        target.style.colorScheme = "light dark";
      }
    }
    return;
  }

  clearHostThemeVariables(target);
  if (opts.fallbackTheme === "light" || opts.fallbackTheme === "dark") {
    target.setAttribute("data-theme", opts.fallbackTheme);
    target.style.colorScheme = opts.fallbackTheme;
  } else {
    target.removeAttribute("data-theme");
    target.style.colorScheme = "light dark";
  }
}

/**
 * Register a `hostcontextchanged` listener, optionally connect the MCP App,
 * apply the initial host context (or active explicit Light/Dark override),
 * and return a callable `ThemeBindingHandle` (backwards-compatible with `() => void`).
 */
export async function connectAndBindTheme<
  TContext extends HostContextLike = HostContextLike,
>(
  app: HostAppLike<TContext>,
  opts: BindThemeOptions = {},
): Promise<ThemeBindingHandle> {
  let internalPreference: ThemePreference = normalizeThemePreference(opts.themePreference);
  let externalGetterActive = typeof opts.getThemePreference === "function";
  let lastHostContext: TContext | undefined;

  const getActivePreference = (): ThemePreference => {
    if (externalGetterActive && typeof opts.getThemePreference === "function") {
      return normalizeThemePreference(opts.getThemePreference());
    }
    return internalPreference;
  };

  const applyCurrent = (): void => {
    applyThemePreference(getActivePreference(), {
      root: opts.root,
      hostContext: lastHostContext,
      fallbackTheme: opts.fallbackTheme,
    });
  };

  const mergeHostContext = (
    prev: TContext | undefined,
    incoming: TContext,
  ): TContext => {
    if (!prev) {
      return incoming;
    }
    const nextTheme = incoming.theme ?? prev.theme;
    const themeFlipped =
      incoming.theme !== undefined &&
      prev.theme !== undefined &&
      incoming.theme !== prev.theme;
    const nextStyles =
      incoming.styles !== undefined
        ? incoming.styles
        : themeFlipped
          ? undefined
          : prev.styles;
    return {
      ...prev,
      ...incoming,
      theme: nextTheme,
      styles: nextStyles,
    };
  };

  const handleContextChange = (ctx: TContext): void => {
    const isThemeOrStyleDelta = ctx.theme !== undefined || ctx.styles !== undefined;
    lastHostContext = mergeHostContext(lastHostContext, ctx);
    if (isThemeOrStyleDelta || getActivePreference() !== "system") {
      applyCurrent();
    }
    opts.onChange?.(ctx);
  };

  let detach: () => void;

  if (typeof app.addEventListener === "function") {
    app.addEventListener("hostcontextchanged", handleContextChange);
    detach = () => {
      app.removeEventListener?.("hostcontextchanged", handleContextChange);
    };
  } else {
    const previousHandler = app.onhostcontextchanged;
    const chainedHandler = (ctx: TContext): void => {
      previousHandler?.(ctx);
      handleContextChange(ctx);
    };
    app.onhostcontextchanged = chainedHandler;
    detach = () => {
      if (app.onhostcontextchanged === chainedHandler) {
        app.onhostcontextchanged = previousHandler;
      }
    };
  }

  // Enforce an explicit initial override right away before async connect resolves.
  if (getActivePreference() !== "system") {
    applyCurrent();
  }

  if (!opts.skipConnect && typeof app.connect === "function") {
    await app.connect();
  }

  const initial = app.getHostContext?.();
  if (initial) {
    handleContextChange(initial);
  } else if (getActivePreference() === "system" && opts.fallbackTheme) {
    applyCurrent();
  }

  const handle = (() => {
    detach();
  }) as ThemeBindingHandle;

  handle.setPreference = (preference: ThemePreference): void => {
    externalGetterActive = false;
    internalPreference = normalizeThemePreference(preference);
    applyThemePreference(internalPreference, {
      root: opts.root,
      hostContext: lastHostContext,
      fallbackTheme: opts.fallbackTheme,
    });
  };
  handle.getPreference = (): ThemePreference => getActivePreference();
  handle.getLastHostContext = (): HostContextLike | undefined => lastHostContext;

  return handle;
}
