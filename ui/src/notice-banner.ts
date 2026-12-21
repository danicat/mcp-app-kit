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

export type InlineNoticeTone = "info" | "warning" | "danger" | "success";

export interface InlineNoticeAction {
  /** Visible button label (e.g. `"Open draft"`, `"Retry"`). */
  label: string;
  /** Visual button style. Defaults to `"default"`. */
  variant?: "default" | "primary" | "ghost";
  /** Click handler invoked when the user activates this action. */
  onClick: () => void;
}

export interface InlineNoticeState {
  /** Banner color semantics. Defaults to `"info"`. */
  tone?: InlineNoticeTone;
  /** Plain-English notice message displayed in the banner. */
  message: string;
  /** Optional action buttons rendered on the right (e.g. Open draft, Retry). */
  actions?: readonly InlineNoticeAction[];
  /** Whether to include a Dismiss button. Defaults to `true`. */
  dismissible?: boolean;
  /** Custom label for the dismiss button. Defaults to `"Dismiss"`. */
  dismissLabel?: string;
  /** Optional callback fired when the user clicks Dismiss. */
  onDismiss?: () => void;
}

export interface InlineNoticeBannerOptions {
  /** Optional initial notice state. Omit or pass `null` to start hidden. */
  initial?: InlineNoticeState | null;
  /** Optional document override for unit tests. */
  document?: Document;
}

export interface InlineNoticeBannerHandle {
  /** Outer wrapper element (`<div class="kit-notice-banner-slot">`) to mount beneath Zone 1 header. */
  readonly element: HTMLElement;
  /** Displays or updates the inline banner with the provided state. */
  show: (state: InlineNoticeState) => void;
  /** Hides and clears the inline banner. */
  hide: () => void;
  /** Returns true while the banner is visible. */
  isVisible: () => boolean;
  /** Removes the banner element from the DOM. */
  destroy: () => void;
}

function clearElementChildren(el: HTMLElement): void {
  while (el.children && el.children.length > 0) {
    const prevLen = el.children.length;
    const child = el.children[prevLen - 1] as
      | { remove?: () => void }
      | undefined;
    if (typeof el.removeChild === "function" && child) {
      el.removeChild(child as unknown as Node);
    } else if (child && typeof child.remove === "function") {
      child.remove();
    } else {
      break;
    }
    if (el.children.length >= prevLen) {
      break;
    }
  }
}

/**
 * Creates a reusable, non-intrusive inline toolbar banner using the same compact
 * design language as the bind-rejection banner—ideal for recovery notices
 * (for example, `"Unsaved draft found"` with **Open draft** + **Dismiss**),
 * status alerts, and actionable errors in Light and Dark themes.
 */
export function createInlineNoticeBanner(
  opts: InlineNoticeBannerOptions = {},
): InlineNoticeBannerHandle {
  const doc = opts.document ?? document;
  const slot = doc.createElement("div");
  slot.className = "kit-notice-banner-slot";
  slot.hidden = true;

  let visible = false;

  const hide = (): void => {
    clearElementChildren(slot);
    slot.hidden = true;
    visible = false;
  };

  const show = (state: InlineNoticeState): void => {
    const cleanMessage = state.message.trim();
    if (!cleanMessage) {
      hide();
      return;
    }

    const tone: InlineNoticeTone = state.tone ?? "info";
    clearElementChildren(slot);

    const banner = doc.createElement("div");
    banner.className = `kit-notice-banner kit-notice-banner-${tone}`;
    banner.setAttribute("role", tone === "danger" ? "alert" : "status");
    banner.setAttribute("data-kit-notice-tone", tone);

    const textEl = doc.createElement("span");
    textEl.className = "kit-notice-banner-text";
    textEl.textContent = cleanMessage;
    banner.appendChild(textEl);

    const actions = state.actions ?? [];
    const dismissible = state.dismissible ?? true;

    if (actions.length > 0 || dismissible) {
      const actionsEl = doc.createElement("div");
      actionsEl.className = "kit-notice-banner-actions";

      for (const action of actions) {
        const btn = doc.createElement("button");
        btn.type = "button";
        const variantClass =
          action.variant === "primary"
            ? "kit-btn kit-btn-primary kit-notice-banner-btn"
            : action.variant === "ghost"
              ? "kit-btn kit-btn-ghost kit-notice-banner-btn"
              : "kit-btn kit-notice-banner-btn";
        btn.className = variantClass;
        btn.textContent = action.label;
        btn.addEventListener("click", () => {
          action.onClick();
        });
        actionsEl.appendChild(btn);
      }

      if (dismissible) {
        const dismissBtn = doc.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "kit-btn kit-btn-ghost kit-notice-banner-btn";
        dismissBtn.textContent = state.dismissLabel?.trim() || "Dismiss";
        dismissBtn.addEventListener("click", () => {
          hide();
          state.onDismiss?.();
        });
        actionsEl.appendChild(dismissBtn);
      }

      banner.appendChild(actionsEl);
    }

    slot.appendChild(banner);
    slot.hidden = false;
    visible = true;
  };

  if (opts.initial) {
    show(opts.initial);
  }

  return {
    element: slot,
    show,
    hide,
    isVisible: () => visible,
    destroy: () => {
      hide();
      slot.remove?.();
    },
  };
}
