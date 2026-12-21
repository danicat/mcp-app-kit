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

import type { InlineNoticeBannerHandle } from "./notice-banner.js";

/** Isolated draft tier: `"unbound"` (`${PLUGIN_DATA}/drafts/`) or `"workspace"` (`<workspace>/.<app>/drafts/`). */
export type DraftScope = "unbound" | "workspace";

export interface DraftSummary {
  name: string;
  scope: DraftScope;
  /** Optional workspace path this draft belongs to when `scope === "workspace"`. */
  workspace?: string;
  path?: string;
  size?: number;
  updatedAt?: string;
}

export interface DraftRecoveryBannerCallbacks {
  onOpen: (draft: DraftSummary) => void;
  onDiscard?: (draft: DraftSummary) => void;
  onDismiss?: (draft: DraftSummary) => void;
  /** Custom primary action label. Defaults to `"Open draft"`. */
  openLabel?: string;
}

const APP_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Resolves the active draft tier from the current bound workspace path:
 * non-empty workspace -> `"workspace"`, empty/unbound -> `"unbound"`.
 */
export function resolveDraftScope(workspace?: string | null): DraftScope {
  return typeof workspace === "string" && workspace.trim().length > 0
    ? "workspace"
    : "unbound";
}

/**
 * Returns the canonical workspace-relative drafts directory (`".<appName>/drafts"`)
 * matching Go `drafts.Store`. Throws if `appName` is invalid.
 */
export function formatWorkspaceDraftsDir(appName: string): string {
  const clean = appName.trim();
  if (!APP_NAME_RE.test(clean)) {
    throw new Error(
      `Invalid appName "${appName}": must match /^[a-z0-9][a-z0-9_-]{0,63}$/.`,
    );
  }
  return `.${clean}/drafts`;
}

function normalizeWorkspaceKey(workspace?: string | null): string {
  return (workspace ?? "").trim().replace(/[\\/]+$/, "");
}

/**
 * Strictly filters drafts to the active scope (bound workspace or unbound mode)
 * so drafts never cross-contaminate between workspaces or between unbound and
 * bound modes.
 */
export function filterDraftsForScope<T extends DraftSummary>(
  drafts: readonly T[],
  workspace?: string | null,
): T[] {
  const targetScope = resolveDraftScope(workspace);
  const targetWS = normalizeWorkspaceKey(workspace);

  return drafts.filter((draft) => {
    if (draft.scope !== targetScope) {
      return false;
    }
    if (targetScope === "workspace") {
      // If a draft carries workspace metadata, it must match the active workspace exactly.
      if (draft.workspace !== undefined) {
        return normalizeWorkspaceKey(draft.workspace) === targetWS;
      }
    }
    return true;
  });
}

/**
 * Displays a standardized non-intrusive `"Unsaved draft found"` recovery banner
 * inside an `InlineNoticeBannerHandle` with **Open draft** and **Dismiss**
 * actions (plus optional **Discard**).
 */
export function showDraftRecoveryBanner(
  banner: InlineNoticeBannerHandle,
  draft: DraftSummary,
  callbacks: DraftRecoveryBannerCallbacks,
): void {
  const label = draft.name.trim() || "untitled";
  const scopeHint =
    draft.scope === "workspace"
      ? "Saved locally for this workspace."
      : "Saved in your unbound drafts folder.";

  const actions: Array<{
    label: string;
    variant?: "default" | "primary" | "ghost";
    onClick: () => void;
  }> = [
    {
      label: callbacks.openLabel?.trim() || "Open draft",
      variant: "primary",
      onClick: () => {
        banner.hide();
        callbacks.onOpen(draft);
      },
    },
  ];

  if (callbacks.onDiscard) {
    const onDiscard = callbacks.onDiscard;
    actions.push({
      label: "Discard",
      variant: "default",
      onClick: () => {
        banner.hide();
        onDiscard(draft);
      },
    });
  }

  banner.show({
    tone: "info",
    message: `Unsaved draft found (${label}). ${scopeHint}`,
    actions,
    dismissible: true,
    dismissLabel: "Dismiss",
    onDismiss: () => {
      callbacks.onDismiss?.(draft);
    },
  });
}
