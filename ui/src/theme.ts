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

export type HostStyleVariables = Readonly<Record<string, string | undefined>>;

export interface HostContextLike {
  theme?: ThemeMode;
  styles?: {
    variables?: HostStyleVariables;
    css?: {
      fonts?: string;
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
  /** Optional callback invoked whenever host context updates are applied. */
  onChange?: (ctx: HostContextLike) => void;
}

const HOST_FONTS_STYLE_ATTR = "data-kit-host-fonts";

function resolveRoot(root?: HTMLElement | null): HTMLElement | null {
  if (root !== undefined) {
    return root;
  }
  if (typeof document !== "undefined" && document.documentElement) {
    return document.documentElement;
  }
  return null;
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
 * host-provided CSS custom properties to the target root element.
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

  if (theme === "light" || theme === "dark") {
    target.setAttribute("data-theme", theme);
    target.style.colorScheme = theme;
  }

  if (variables) {
    for (const [key, value] of Object.entries(variables)) {
      if (!key.startsWith("--")) {
        continue;
      }
      if (typeof value === "string" && value.length > 0) {
        target.style.setProperty(key, value);
      } else if (value === "") {
        target.style.removeProperty(key);
      }
    }
  }
}

/**
 * Apply host fonts CSS into a single deduplicated `<style>` tag if provided.
 */
function applyHostFontsIfPresent(fontCss?: string): void {
  if (!fontCss || typeof document === "undefined" || !document.head) {
    return;
  }
  const existing = document.head.querySelector(`style[${HOST_FONTS_STYLE_ATTR}]`);
  if (existing) {
    if (existing.textContent !== fontCss) {
      existing.textContent = fontCss;
    }
    return;
  }
  const style = document.createElement("style");
  style.setAttribute(HOST_FONTS_STYLE_ATTR, "true");
  style.textContent = fontCss;
  document.head.appendChild(style);
}

/**
 * Apply theme, style variables, and optional font CSS from an MCP host context object.
 */
export function applyHostContext(
  ctx?: HostContextLike | null,
  root?: HTMLElement | null,
): void {
  if (!ctx) {
    return;
  }
  applyTheme(ctx.theme, ctx.styles?.variables, root);
  applyHostFontsIfPresent(ctx.styles?.css?.fonts);
}

/**
 * Register a `hostcontextchanged` listener, optionally connect the MCP App,
 * apply the initial host context immediately, and return a cleanup function.
 */
export async function connectAndBindTheme<
  TContext extends HostContextLike = HostContextLike,
>(
  app: HostAppLike<TContext>,
  opts: BindThemeOptions = {},
): Promise<() => void> {
  const handleContextChange = (ctx: TContext): void => {
    applyHostContext(ctx, opts.root);
    opts.onChange?.(ctx);
  };

  let cleanup: () => void;

  if (typeof app.addEventListener === "function") {
    app.addEventListener("hostcontextchanged", handleContextChange);
    cleanup = () => {
      app.removeEventListener?.("hostcontextchanged", handleContextChange);
    };
  } else {
    const previousHandler = app.onhostcontextchanged;
    const chainedHandler = (ctx: TContext): void => {
      previousHandler?.(ctx);
      handleContextChange(ctx);
    };
    app.onhostcontextchanged = chainedHandler;
    cleanup = () => {
      if (app.onhostcontextchanged === chainedHandler) {
        app.onhostcontextchanged = previousHandler;
      }
    };
  }

  if (!opts.skipConnect && typeof app.connect === "function") {
    await app.connect();
  }

  const initial = app.getHostContext?.();
  if (initial) {
    handleContextChange(initial);
  }

  return cleanup;
}
