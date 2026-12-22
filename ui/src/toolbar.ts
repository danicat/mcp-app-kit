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

import type { SettingsScope } from "./settings.js";
import { renderWorkspaceOverrideIndicator } from "./settings-dialog.js";

export type ToolbarLayout = "wrap" | "scroll";

export interface ResponsiveToolbarOptions {
  /** Initial toolbar layout mode. Defaults to `"wrap"`. */
  layout?: ToolbarLayout;
  /** Accessible label for `role="toolbar"`. Defaults to `"Toolbar"`. */
  ariaLabel?: string;
  /** Optional additional class name(s) appended after `kit-toolbar`. */
  className?: string;
  /** Optional initial child nodes appended into the toolbar. */
  children?: readonly Node[];
  /** Optional document override for unit tests. */
  document?: Document;
}

export interface ResponsiveToolbarHandle {
  /** Toolbar element (`<div class="kit-toolbar" role="toolbar" data-layout="wrap|scroll">`). */
  readonly element: HTMLElement;
  /** Returns the active toolbar layout (`"wrap"` or `"scroll"`). */
  getLayout: () => ToolbarLayout;
  /** Switches the toolbar layout and updates `data-layout`. */
  setLayout: (layout: ToolbarLayout) => void;
  /** Appends one or more child nodes to the toolbar. */
  append: (...nodes: Node[]) => void;
  /** Removes the toolbar element from the DOM. */
  destroy: () => void;
}

export interface ToolbarLayoutSnapshot {
  /** Layout saved at the `"global"` tier, if any. */
  globalLayout?: ToolbarLayout;
  /** Layout saved at the `"workspace"` tier, if any. */
  workspaceLayout?: ToolbarLayout;
  /** Explicit override indicator flag; derived from `workspaceBound && Boolean(workspaceLayout)` if omitted. */
  workspaceOverridden?: boolean;
  /** Whether a workspace is currently bound. */
  workspaceBound?: boolean;
  /** Optional default layout override. */
  defaultLayout?: ToolbarLayout;
}

export interface ToolbarLayoutSettingOptions {
  /** Control label. Defaults to `"Tool bar layout"`. */
  label?: string;
  /** Optional helper description text. */
  description?: string;
  /** Default layout when neither global nor workspace is set. Defaults to `"wrap"`. */
  defaultLayout?: ToolbarLayout;
  /** Initial layout value when `snapshot` is omitted. Defaults to `"wrap"`. */
  initialLayout?: ToolbarLayout;
  /** Initial preference tier. Defaults to `"global"`. */
  scope?: SettingsScope;
  /** Optional initial two-tier settings snapshot. */
  snapshot?: ToolbarLayoutSnapshot;
  /** Render a compact `.kit-toolbar-setting-row` without card chrome when `true`. Defaults to `false`. */
  bare?: boolean;
  /** Fired when the user selects `"wrap"` or `"scroll"`. */
  onChange?: (
    layout: ToolbarLayout,
    scope: SettingsScope,
  ) => Promise<void> | void;
  /** Fired when the user clicks `"Reset to General"` on the workspace override indicator. */
  onResetWorkspaceOverride?: () => Promise<void> | void;
  /** Optional document override for unit tests. */
  document?: Document;
}

export interface ToolbarLayoutSettingHandle {
  /** Root element (`.kit-settings-card.kit-toolbar-setting` or `.kit-toolbar-setting-row`). */
  readonly element: HTMLElement;
  /** Returns the currently selected layout (`"wrap"` or `"scroll"`). */
  getLayout: () => ToolbarLayout;
  /** Updates the selected layout without invoking `onChange`. */
  setLayout: (layout: ToolbarLayout) => void;
  /** Updates the active two-tier settings scope (`"global"` or `"workspace"`). */
  setScope: (scope: SettingsScope) => void;
  /** Updates the two-tier settings snapshot and refreshes selection and override indicator. */
  setSnapshot: (snap: ToolbarLayoutSnapshot) => void;
  /** Detaches listeners and removes the control from the DOM. */
  destroy: () => void;
}

const DEFAULT_TOOLBAR_DESCRIPTION =
  "Wrap keeps every toolbar action visible across rows; Scroll keeps a single horizontal strip.";

/**
 * Type guard verifying a value is a valid `ToolbarLayout` (`"wrap"` or `"scroll"`).
 */
export function isToolbarLayout(value: unknown): value is ToolbarLayout {
  return value === "wrap" || value === "scroll";
}

function assertToolbarLayout(layout: unknown): ToolbarLayout {
  if (!isToolbarLayout(layout)) {
    throw new Error(
      `Invalid toolbar layout "${String(layout)}". Expected "wrap" or "scroll".`,
    );
  }
  return layout;
}

/**
 * Creates a responsive toolbar container (`<div class="kit-toolbar" role="toolbar" data-layout="wrap|scroll">`)
 * that switches cleanly between multi-row wrapping (default) and single-row horizontal scrolling.
 */
export function createResponsiveToolbar(
  opts: ResponsiveToolbarOptions = {},
): ResponsiveToolbarHandle {
  const doc = opts.document ?? document;
  let layout: ToolbarLayout = assertToolbarLayout(opts.layout ?? "wrap");

  const toolbar = doc.createElement("div");
  toolbar.className = opts.className?.trim()
    ? `kit-toolbar ${opts.className.trim()}`
    : "kit-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", opts.ariaLabel?.trim() || "Toolbar");
  toolbar.setAttribute("data-layout", layout);

  if (opts.children) {
    for (const node of opts.children) {
      toolbar.appendChild(node);
    }
  }

  return {
    element: toolbar,
    getLayout: () => layout,
    setLayout: (next: ToolbarLayout) => {
      layout = assertToolbarLayout(next);
      toolbar.setAttribute("data-layout", layout);
    },
    append: (...nodes: Node[]) => {
      for (const node of nodes) {
        toolbar.appendChild(node);
      }
    },
    destroy: () => {
      toolbar.remove?.();
    },
  };
}

/**
 * Creates the built-in Appearance setting control (`"Tool bar layout"`) with a
 * `Wrap` | `Scroll` segmented radiogroup, helper copy, and two-tier
 * `General` / `This Workspace` override support.
 */
export function createToolbarLayoutSetting(
  opts: ToolbarLayoutSettingOptions = {},
): ToolbarLayoutSettingHandle {
  const doc = opts.document ?? document;

  let defaultLayout: ToolbarLayout = assertToolbarLayout(
    opts.defaultLayout ?? opts.snapshot?.defaultLayout ?? "wrap",
  );
  let activeScope: SettingsScope = opts.scope ?? "global";
  let snapshot: ToolbarLayoutSnapshot | null = opts.snapshot
    ? { ...opts.snapshot }
    : null;

  const resolveScopedLayout = (): ToolbarLayout => {
    if (snapshot) {
      if (
        activeScope === "workspace" &&
        snapshot.workspaceBound &&
        snapshot.workspaceLayout !== undefined
      ) {
        return assertToolbarLayout(snapshot.workspaceLayout);
      }
      if (snapshot.globalLayout !== undefined) {
        return assertToolbarLayout(snapshot.globalLayout);
      }
      return defaultLayout;
    }
    return assertToolbarLayout(opts.initialLayout ?? defaultLayout);
  };

  const isCurrentlyOverridden = (): boolean => {
    if (!snapshot || !snapshot.workspaceBound) {
      return false;
    }
    if (snapshot.workspaceOverridden !== undefined) {
      return snapshot.workspaceOverridden;
    }
    return snapshot.workspaceLayout !== undefined;
  };

  let currentLayout: ToolbarLayout = resolveScopedLayout();

  const root = doc.createElement(opts.bare ? "div" : "section");
  root.className = opts.bare
    ? "kit-toolbar-setting-row"
    : "kit-settings-card kit-toolbar-setting";
  root.setAttribute("data-kit-toolbar-setting", "true");

  const labelText = opts.label?.trim() || "Tool bar layout";

  const header = doc.createElement("div");
  header.className = "kit-settings-card-header";

  const heading = doc.createElement(opts.bare ? "span" : "h3");
  heading.className = opts.bare ? "kit-label" : "kit-settings-card-title";
  heading.textContent = labelText;

  header.appendChild(heading);
  root.appendChild(header);

  // Segmented radiogroup: Wrap | Scroll
  const radioGroup = doc.createElement("div");
  radioGroup.className = "kit-settings-scope-bar kit-toolbar-layout-control";
  radioGroup.setAttribute("role", "radiogroup");
  radioGroup.setAttribute("aria-label", labelText);

  const wrapBtn = doc.createElement("button");
  wrapBtn.type = "button";
  wrapBtn.className = "kit-settings-scope-btn kit-toolbar-layout-btn";
  wrapBtn.setAttribute("role", "radio");
  wrapBtn.setAttribute("data-layout-option", "wrap");
  wrapBtn.textContent = "Wrap";

  const scrollBtn = doc.createElement("button");
  scrollBtn.type = "button";
  scrollBtn.className = "kit-settings-scope-btn kit-toolbar-layout-btn";
  scrollBtn.setAttribute("role", "radio");
  scrollBtn.setAttribute("data-layout-option", "scroll");
  scrollBtn.textContent = "Scroll";

  radioGroup.appendChild(wrapBtn);
  radioGroup.appendChild(scrollBtn);
  root.appendChild(radioGroup);

  const descriptionEl = doc.createElement("p");
  descriptionEl.className = "kit-settings-card-detail kit-toolbar-setting-desc";
  descriptionEl.textContent =
    opts.description?.trim() || DEFAULT_TOOLBAR_DESCRIPTION;
  root.appendChild(descriptionEl);

  const handleResetOverride = (): void => {
    void (async () => {
      await opts.onResetWorkspaceOverride?.();
      if (snapshot) {
        snapshot = {
          ...snapshot,
          workspaceLayout: undefined,
          workspaceOverridden: false,
        };
        currentLayout = resolveScopedLayout();
        syncUI();
      }
    })();
  };

  const overrideRow = renderWorkspaceOverrideIndicator(
    isCurrentlyOverridden(),
    handleResetOverride,
    doc,
  );
  root.appendChild(overrideRow);

  const syncUI = (): void => {
    wrapBtn.setAttribute("aria-checked", String(currentLayout === "wrap"));
    scrollBtn.setAttribute("aria-checked", String(currentLayout === "scroll"));
    overrideRow.hidden = !isCurrentlyOverridden();
  };

  const selectLayout = (next: ToolbarLayout): void => {
    const validated = assertToolbarLayout(next);
    const changed = validated !== currentLayout;
    currentLayout = validated;
    if (snapshot) {
      if (activeScope === "workspace" && snapshot.workspaceBound) {
        snapshot = {
          ...snapshot,
          workspaceLayout: validated,
          workspaceOverridden: true,
        };
      } else {
        snapshot = {
          ...snapshot,
          globalLayout: validated,
        };
      }
    }
    syncUI();
    if (changed || (activeScope === "workspace" && snapshot?.workspaceBound)) {
      void opts.onChange?.(currentLayout, activeScope);
    }
  };

  const onWrapClick = (): void => {
    selectLayout("wrap");
  };
  const onScrollClick = (): void => {
    selectLayout("scroll");
  };

  wrapBtn.addEventListener("click", onWrapClick);
  scrollBtn.addEventListener("click", onScrollClick);

  syncUI();

  return {
    element: root,
    getLayout: () => currentLayout,
    setLayout: (layout: ToolbarLayout) => {
      currentLayout = assertToolbarLayout(layout);
      syncUI();
    },
    setScope: (scope: SettingsScope) => {
      activeScope = scope;
      if (snapshot) {
        currentLayout = resolveScopedLayout();
      }
      syncUI();
    },
    setSnapshot: (snap: ToolbarLayoutSnapshot) => {
      snapshot = { ...snap };
      if (snap.defaultLayout !== undefined) {
        defaultLayout = assertToolbarLayout(snap.defaultLayout);
      }
      currentLayout = resolveScopedLayout();
      syncUI();
    },
    destroy: () => {
      wrapBtn.removeEventListener("click", onWrapClick);
      scrollBtn.removeEventListener("click", onScrollClick);
      root.remove?.();
    },
  };
}
