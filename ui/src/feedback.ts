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

import { KIT_PRIMITIVES_CSS, KIT_SHADOW_BASE_CSS } from "./embedded-styles.js";
import { syncHostThemeAttribute } from "./theme.js";

/** Custom DOM event dispatched on `Document` to dismiss all active managed tooltips immediately. */
export const KIT_DISMISS_TOOLTIPS_EVENT = "kit:dismiss-tooltips";

export type KitTooltipPlacement = "top" | "bottom";

export interface KitTooltipsOptions {
  /** Root Document, HTMLElement, or ShadowRoot to delegate pointer/focus listeners on. Defaults to `document`. */
  root?: Document | HTMLElement | ShadowRoot;
  /** Optional document override for unit tests. Defaults to `root.ownerDocument ?? document`. */
  document?: Document;
  /** Mount parent element for the Shadow-DOM tooltip host. Defaults to `doc.body`. */
  mountParent?: HTMLElement | null;
  /** Optional window override for blur/resize/viewport dimensions (useful in tests). */
  window?: Window | null;
  /** Minimum pixel inset from viewport edges when clamping tooltip coordinates. Defaults to `8`. */
  viewportPadding?: number;
  /** Gap in pixels between the trigger element and the tooltip. Defaults to `6`. */
  offset?: number;
}

export interface KitTooltipsHandle {
  /** Shadow-DOM host element (`<div class="kit-tooltip-host">`) mounted in the document. */
  readonly element: HTMLElement;
  /** Open Shadow Root isolating tooltip styles, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  /** The shared managed tooltip element (`role="tooltip"`). */
  readonly tooltip: HTMLElement;
  /** Programmatically display the tooltip anchored to `trigger`. */
  showFor: (trigger: HTMLElement, text?: string, kbd?: string) => void;
  /** Immediately hide the tooltip if visible. */
  dismiss: () => void;
  /** Returns true while the tooltip is currently shown. */
  isVisible: () => boolean;
  /** Removes all listeners and unmounts the tooltip host. */
  destroy: () => void;
}

export type ToastTone = "info" | "success" | "warning" | "danger";

export interface ToastAction {
  /** Visible button label (e.g. `"Send to Agent"`, `"Copy"`). */
  label: string;
  /** Renders the action with primary accent emphasis when true. */
  primary?: boolean;
  /** Handler invoked on click; receives a `dismiss` callback to close this toast. */
  onClick: (dismiss: () => void) => void | Promise<void>;
}

export interface ToastOptions {
  /** Optional stable identifier; reusing an active ID replaces that toast in place. */
  id?: string;
  /** Semantic tone. Defaults to `"info"`. */
  tone?: ToastTone;
  /** Optional short heading shown in the toast header row. */
  title?: string;
  /** Multiline message or detailed error text rendered inside the scrollable toast body. */
  message: string;
  /** Optional non-shrinking action buttons rendered cleanly below the scrollable body. */
  actions?: readonly ToastAction[];
  /**
   * Auto-dismiss timeout in milliseconds. Pass `0` for sticky notifications.
   * Defaults: `"info"`/`"success"` = `5000`, `"warning"` = `7000`, `"danger"` = `0`.
   */
  durationMs?: number;
  /** Optional callback invoked once when the toast is dismissed. */
  onDismiss?: () => void;
}

export interface ToastItemHandle {
  readonly id: string;
  readonly element: HTMLElement;
  dismiss: () => void;
}

export interface ToastRegionOptions {
  /** Optional document override for unit tests. */
  document?: Document;
  /** Mount parent element for the Shadow-DOM toast host. Defaults to `doc.body`. */
  mountParent?: HTMLElement | null;
  /** Accessible label for the toast region container. Defaults to `"Notifications"`. */
  ariaLabel?: string;
  /**
   * Extra bottom clearance in pixels (for example, to sit cleanly above a Zone 4 Agent Dock).
   * Sets `--kit-toast-bottom-offset` on the toast host and region. When omitted, inherits
   * `--kit-toast-bottom-offset` from CSS (defaulting to `0px`).
   */
  bottomOffsetPx?: number;
  /**
   * Maximum number of active toasts visible at once before evicting the oldest toast.
   * Defaults to `3`. Pass `0` for unlimited.
   */
  maxVisible?: number;
}

export interface ToastRegionHandle {
  /** Shadow-DOM host element (`<div class="kit-toast-host">`). */
  readonly element: HTMLElement;
  /** Open Shadow Root isolating toast styles, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  /** Displays a new toast (or deduplicates/replaces an active toast in place). */
  show: (toast: ToastOptions) => ToastItemHandle;
  /** Dismisses an active toast by `id`. Returns true if a toast was removed. */
  dismiss: (id: string) => boolean;
  /** Dismisses all active toasts in this region. */
  clear: () => void;
  /** Updates the bottom dock clearance in pixels (`--kit-toast-bottom-offset`). */
  setBottomOffset: (px: number) => void;
  /** Returns the number of active toasts in this region. */
  count: () => number;
  /** Clears all timers/toasts, detaches theme sync, and unmounts the host. */
  destroy: () => void;
}

interface PopoverMethods {
  showPopover?: () => void;
  hidePopover?: () => void;
}

interface UnrefableTimer {
  unref?: () => void;
}

const activeTooltipDismissers = new Set<{
  doc: Document;
  managedEl: HTMLElement | null;
  dismiss: () => void;
}>();
const defaultToastRegions = new WeakMap<Document, ToastRegionHandle>();
let toastIdCounter = 0;

function supportsPopover(el: HTMLElement): boolean {
  const candidate = el as unknown as PopoverMethods;
  return (
    typeof candidate.showPopover === "function" &&
    typeof candidate.hidePopover === "function"
  );
}

function createCloseIcon(doc: Document): SVGSVGElement {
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

  const line1 = doc.createElementNS(ns, "line");
  line1.setAttribute("x1", "18");
  line1.setAttribute("y1", "6");
  line1.setAttribute("x2", "6");
  line1.setAttribute("y2", "18");

  const line2 = doc.createElementNS(ns, "line");
  line2.setAttribute("x1", "6");
  line2.setAttribute("y1", "6");
  line2.setAttribute("x2", "18");
  line2.setAttribute("y2", "18");

  svg.appendChild(line1);
  svg.appendChild(line2);
  return svg;
}

function hasClassToken(el: HTMLElement, token: string): boolean {
  if (el.classList && typeof el.classList.contains === "function") {
    return el.classList.contains(token);
  }
  const raw = typeof el.className === "string" ? el.className : "";
  if (!raw) {
    return false;
  }
  return raw.split(/\s+/).includes(token);
}

function clearElementChildren(el: HTMLElement): void {
  while (el.children && el.children.length > 0) {
    const prevLen = el.children.length;
    const child = el.children[prevLen - 1] as { remove?: () => void } | undefined;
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

function isTooltipTrigger(el: HTMLElement): boolean {
  if (typeof el.getAttribute === "function") {
    const attr = el.getAttribute("data-kit-tooltip");
    if (attr !== null && attr.trim().length > 0) {
      return true;
    }
  }
  return hasClassToken(el, "kit-tooltip-anchor");
}

function findTooltipTrigger(
  target: EventTarget | null,
  boundary: Document | HTMLElement | ShadowRoot,
): HTMLElement | null {
  let node = target as (HTMLElement & { parentNode?: unknown; parentElement?: HTMLElement | null }) | null;
  while (node && typeof node === "object") {
    if (isTooltipTrigger(node)) {
      return node;
    }
    if (node === boundary) {
      return null;
    }
    node = (node.parentElement ?? node.parentNode ?? null) as
      | (HTMLElement & { parentNode?: unknown; parentElement?: HTMLElement | null })
      | null;
  }
  return null;
}

function findTooltipTriggerFromEvent(
  event: Event,
  boundary: Document | HTMLElement | ShadowRoot,
): HTMLElement | null {
  if (typeof event.composedPath === "function") {
    const path = event.composedPath();
    for (const entry of path) {
      if (entry === boundary) {
        break;
      }
      if (entry && typeof entry === "object" && isTooltipTrigger(entry as HTMLElement)) {
        return entry as HTMLElement;
      }
    }
  }
  return findTooltipTrigger(event.target, boundary);
}

function extractTooltipText(trigger: HTMLElement, explicit?: string): string {
  if (explicit !== undefined) {
    return explicit.trim();
  }
  if (typeof trigger.getAttribute === "function") {
    const attr = trigger.getAttribute("data-kit-tooltip");
    if (attr && attr.trim().length > 0) {
      return attr.trim();
    }
  }
  if (hasClassToken(trigger, "kit-tooltip-anchor")) {
    if (typeof trigger.querySelector === "function") {
      const childTip = trigger.querySelector(".kit-tooltip");
      const childText = childTip?.textContent?.trim();
      if (childText) {
        return childText;
      }
    }
    if (typeof trigger.getAttribute === "function") {
      const aria = trigger.getAttribute("aria-label")?.trim();
      if (aria) {
        return aria;
      }
    }
  }
  return "";
}

function extractTooltipKbd(trigger: HTMLElement, explicit?: string): string {
  if (explicit !== undefined) {
    return explicit.trim();
  }
  if (typeof trigger.getAttribute === "function") {
    return (trigger.getAttribute("data-kit-tooltip-kbd") ?? "").trim();
  }
  return "";
}

function extractTooltipPlacement(trigger: HTMLElement): KitTooltipPlacement {
  if (typeof trigger.getAttribute === "function") {
    const raw = trigger.getAttribute("data-kit-tooltip-placement");
    if (raw === "top" || raw === "bottom") {
      return raw;
    }
  }
  return "bottom";
}

function isNodeInside(container: HTMLElement, candidate: unknown): boolean {
  if (!candidate || typeof candidate !== "object") {
    return false;
  }
  if (candidate === container) {
    return true;
  }
  if (typeof container.contains === "function") {
    try {
      return container.contains(candidate as Node);
    } catch {
      // Fall through to parentNode walk for mock elements.
    }
  }
  let cur = (candidate as { parentNode?: unknown }).parentNode;
  while (cur && typeof cur === "object") {
    if (cur === container) {
      return true;
    }
    cur = (cur as { parentNode?: unknown }).parentNode;
  }
  return false;
}

/**
 * Immediately hides all active managed tooltips and dispatches `KIT_DISMISS_TOOLTIPS_EVENT`
 * on the target document (if it supports event dispatch).
 */
export function dismissKitTooltips(doc?: Document): void {
  const targetDoc =
    doc ?? (typeof document !== "undefined" ? document : undefined);

  for (const entry of activeTooltipDismissers) {
    if (!doc || entry.doc === doc) {
      entry.dismiss();
    }
  }

  if (targetDoc && typeof targetDoc.dispatchEvent === "function") {
    const event =
      typeof CustomEvent === "function"
        ? new CustomEvent(KIT_DISMISS_TOOLTIPS_EVENT)
        : typeof Event === "function"
          ? new Event(KIT_DISMISS_TOOLTIPS_EVENT)
          : ({ type: KIT_DISMISS_TOOLTIPS_EVENT } as Event);
    targetDoc.dispatchEvent(event);
  }
}

/**
 * Initializes the managed top-layer Shadow-DOM tooltip controller for `[data-kit-tooltip]`
 * and `.kit-tooltip-anchor` elements with viewport edge clamping and immediate auto-dismissal.
 */
export function initKitTooltips(
  opts: KitTooltipsOptions = {},
): KitTooltipsHandle {
  const rootTarget: Document | HTMLElement | ShadowRoot =
    opts.root ??
    opts.document ??
    (typeof document !== "undefined" ? document : (undefined as unknown as Document));

  if (!rootTarget) {
    throw new Error(
      "initKitTooltips requires a Document, HTMLElement, or ShadowRoot root (pass opts.document or opts.root in non-browser environments).",
    );
  }

  const doc: Document =
    opts.document ??
    ("createElement" in rootTarget
      ? (rootTarget as Document)
      : "host" in rootTarget && rootTarget.host
        ? rootTarget.host.ownerDocument ?? document
        : (rootTarget as HTMLElement).ownerDocument ?? document);

  const win: Window | null =
    opts.window !== undefined
      ? opts.window
      : typeof window !== "undefined"
        ? window
        : null;

  const viewportPadding = Math.max(0, opts.viewportPadding ?? 8);
  const offset = Math.max(0, opts.offset ?? 6);

  const host = doc.createElement("div");
  host.className = "kit-tooltip-host";

  let shadowRoot: ShadowRoot | null = null;
  if (typeof host.attachShadow === "function") {
    shadowRoot = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}`;
    shadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(host, doc);

  const tooltipEl = doc.createElement("div");
  tooltipEl.className = "kit-tooltip kit-tooltip-managed";
  tooltipEl.setAttribute("role", "tooltip");
  tooltipEl.setAttribute("aria-hidden", "true");
  tooltipEl.hidden = true;

  const hasPopover = supportsPopover(tooltipEl);
  if (hasPopover) {
    tooltipEl.setAttribute("popover", "manual");
  }
  if (tooltipEl.style) {
    tooltipEl.style.position = "fixed";
    tooltipEl.style.zIndex = "2147483645";
    tooltipEl.style.margin = "0";
    tooltipEl.style.right = "auto";
    tooltipEl.style.bottom = "auto";
    tooltipEl.style.transform = "none";
  }

  if (shadowRoot) {
    shadowRoot.appendChild(tooltipEl);
  } else {
    host.appendChild(tooltipEl);
  }

  const parent =
    opts.mountParent !== undefined
      ? opts.mountParent
      : typeof doc.body !== "undefined"
        ? doc.body
        : null;
  parent?.appendChild(host);

  let visible = false;
  let popoverOpen = false;
  let activeTrigger: HTMLElement | null = null;

  const dismiss = (): void => {
    if (!visible && !popoverOpen && !activeTrigger) {
      return;
    }
    visible = false;
    activeTrigger = null;
    tooltipEl.hidden = true;
    tooltipEl.setAttribute("aria-hidden", "true");
    if (hasPopover && popoverOpen) {
      popoverOpen = false;
      (tooltipEl as unknown as PopoverMethods).hidePopover?.();
    }
  };

  const positionTooltip = (
    trigger: HTMLElement,
    textLen: number,
    kbdLen: number,
  ): void => {
    const viewportWidth =
      (win && typeof win.innerWidth === "number" && win.innerWidth > 0
        ? win.innerWidth
        : doc.documentElement?.clientWidth) || 380;
    const viewportHeight =
      (win && typeof win.innerHeight === "number" && win.innerHeight > 0
        ? win.innerHeight
        : doc.documentElement?.clientHeight) || 640;

    const maxTooltipWidth = Math.max(80, viewportWidth - viewportPadding * 2);
    if (tooltipEl.style) {
      tooltipEl.style.maxWidth = `${maxTooltipWidth}px`;
    }

    const rawTriggerRect =
      typeof trigger.getBoundingClientRect === "function"
        ? trigger.getBoundingClientRect()
        : { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 };
    const triggerTop = rawTriggerRect.top;
    const triggerLeft = rawTriggerRect.left;
    const triggerWidth = rawTriggerRect.width;
    const triggerHeight = rawTriggerRect.height;
    const triggerBottom =
      typeof rawTriggerRect.bottom === "number" && rawTriggerRect.bottom > 0
        ? rawTriggerRect.bottom
        : triggerTop + triggerHeight;

    const rawTipRect =
      typeof tooltipEl.getBoundingClientRect === "function"
        ? tooltipEl.getBoundingClientRect()
        : { width: 0, height: 0 };
    const estimatedWidth = Math.min(
      maxTooltipWidth,
      Math.max(48, (textLen + kbdLen) * 7 + (kbdLen > 0 ? 34 : 20)),
    );
    const tipWidth =
      rawTipRect.width > 0 ? Math.min(rawTipRect.width, maxTooltipWidth) : estimatedWidth;
    const tipHeight = rawTipRect.height > 0 ? rawTipRect.height : 28;

    const idealLeft = triggerLeft + triggerWidth / 2 - tipWidth / 2;
    const maxLeft = Math.max(viewportPadding, viewportWidth - viewportPadding - tipWidth);
    const clampedLeft = Math.min(Math.max(idealLeft, viewportPadding), maxLeft);

    const preferred = extractTooltipPlacement(trigger);
    const topBelow = triggerBottom + offset;
    const topAbove = triggerTop - offset - tipHeight;

    let actualPlacement: KitTooltipPlacement = preferred;
    let chosenTop: number;

    if (preferred === "top") {
      if (topAbove >= viewportPadding || topBelow + tipHeight > viewportHeight - viewportPadding) {
        chosenTop = topAbove;
        actualPlacement = "top";
      } else {
        chosenTop = topBelow;
        actualPlacement = "bottom";
      }
    } else {
      if (topBelow + tipHeight <= viewportHeight - viewportPadding || topAbove < viewportPadding) {
        chosenTop = topBelow;
        actualPlacement = "bottom";
      } else {
        chosenTop = topAbove;
        actualPlacement = "top";
      }
    }

    const maxTop = Math.max(viewportPadding, viewportHeight - viewportPadding - tipHeight);
    const clampedTop = Math.min(Math.max(chosenTop, viewportPadding), maxTop);

    tooltipEl.setAttribute("data-kit-tooltip-actual-placement", actualPlacement);
    if (tooltipEl.style) {
      tooltipEl.style.left = `${Math.round(clampedLeft)}px`;
      tooltipEl.style.top = `${Math.round(clampedTop)}px`;
    }
  };

  const showFor = (
    trigger: HTMLElement,
    text?: string,
    kbd?: string,
  ): void => {
    const cleanText = extractTooltipText(trigger, text);
    if (!cleanText) {
      dismiss();
      return;
    }
    const cleanKbd = extractTooltipKbd(trigger, kbd);

    clearElementChildren(tooltipEl);

    const labelSpan = doc.createElement("span");
    labelSpan.className = "kit-tooltip-text";
    labelSpan.textContent = cleanText;
    tooltipEl.appendChild(labelSpan);

    if (cleanKbd) {
      const kbdEl = doc.createElement("kbd");
      kbdEl.className = "kit-tooltip-kbd";
      kbdEl.textContent = cleanKbd;
      tooltipEl.appendChild(kbdEl);
    }

    activeTrigger = trigger;
    tooltipEl.hidden = false;
    tooltipEl.setAttribute("aria-hidden", "false");
    visible = true;

    if (hasPopover) {
      const pop = tooltipEl as unknown as PopoverMethods;
      if (popoverOpen) {
        pop.hidePopover?.();
      }
      pop.showPopover?.();
      popoverOpen = true;
    }

    positionTooltip(trigger, cleanText.length, cleanKbd.length);
  };

  const onEnterOrFocus = (event: Event): void => {
    const trigger = findTooltipTriggerFromEvent(event, rootTarget);
    if (!trigger) {
      return;
    }
    showFor(trigger);
  };

  const onPointerLeaveOrOut = (event: Event): void => {
    if (!activeTrigger) {
      return;
    }
    const related = (event as MouseEvent).relatedTarget ?? null;
    if (related && isNodeInside(activeTrigger, related)) {
      return;
    }
    const target =
      typeof event.composedPath === "function"
        ? (event.composedPath()[0] ?? event.target)
        : event.target;
    if (
      event.type === "pointerleave" &&
      target &&
      target !== activeTrigger &&
      !isNodeInside(activeTrigger, target)
    ) {
      return;
    }
    dismiss();
  };

  const onImmediateDismiss = (): void => {
    dismiss();
  };

  const onKeyDown = (event: Event): void => {
    if (!visible) {
      return;
    }
    const key = (event as KeyboardEvent).key;
    if (key === "Escape" || key === "Enter" || key === " " || key === "Spacebar") {
      dismiss();
    }
  };

  const managedEl = (
    rootTarget === doc
      ? doc.documentElement
      : "host" in rootTarget
        ? rootTarget.host
        : (rootTarget as HTMLElement)
  ) as HTMLElement | null;
  const registryEntry = { doc, managedEl, dismiss };
  activeTooltipDismissers.add(registryEntry);
  managedEl?.setAttribute?.("data-kit-tooltips-managed", "true");

  const rootEvents: Array<[string, EventListener, boolean]> = [
    ["pointerenter", onEnterOrFocus, true],
    ["mouseover", onEnterOrFocus, false],
    ["focusin", onEnterOrFocus, false],
    ["pointerleave", onPointerLeaveOrOut, true],
    ["mouseout", onPointerLeaveOrOut, false],
    ["focusout", onImmediateDismiss, false],
    ["blur", onImmediateDismiss, true],
    ["pointerdown", onImmediateDismiss, true],
    ["mousedown", onImmediateDismiss, true],
    ["click", onImmediateDismiss, true],
    ["keydown", onKeyDown, true],
  ];

  for (const [ev, handler, capture] of rootEvents) {
    rootTarget.addEventListener?.(ev, handler, capture);
  }

  const docEvents: Array<[string, EventListener, boolean]> = [
    ["scroll", onImmediateDismiss, true],
    [KIT_DISMISS_TOOLTIPS_EVENT, onImmediateDismiss, false],
  ];
  if (doc !== rootTarget) {
    docEvents.push(
      ["pointerdown", onImmediateDismiss, true],
      ["mousedown", onImmediateDismiss, true],
      ["click", onImmediateDismiss, true],
      ["keydown", onKeyDown, true],
    );
  }

  for (const [ev, handler, capture] of docEvents) {
    doc.addEventListener?.(ev, handler, capture);
  }

  win?.addEventListener?.("blur", onImmediateDismiss);
  win?.addEventListener?.("resize", onImmediateDismiss);
  win?.addEventListener?.("scroll", onImmediateDismiss, true);

  return {
    element: host,
    shadowRoot,
    tooltip: tooltipEl,
    showFor,
    dismiss,
    isVisible: () => visible,
    destroy: () => {
      dismiss();
      activeTooltipDismissers.delete(registryEntry);
      if (managedEl) {
        let hasAnotherController = false;
        for (const entry of activeTooltipDismissers) {
          if (entry.managedEl === managedEl) {
            hasAnotherController = true;
            break;
          }
        }
        if (!hasAnotherController) {
          managedEl.removeAttribute?.("data-kit-tooltips-managed");
        }
      }
      for (const [ev, handler, capture] of rootEvents) {
        rootTarget.removeEventListener?.(ev, handler, capture);
      }
      for (const [ev, handler, capture] of docEvents) {
        doc.removeEventListener?.(ev, handler, capture);
      }
      win?.removeEventListener?.("blur", onImmediateDismiss);
      win?.removeEventListener?.("resize", onImmediateDismiss);
      win?.removeEventListener?.("scroll", onImmediateDismiss, true);
      detachThemeSync();
      tooltipEl.remove?.();
      host.remove?.();
    },
  };
}

function defaultToastDurationMs(tone: ToastTone): number {
  if (tone === "danger") {
    return 0;
  }
  if (tone === "warning") {
    return 7000;
  }
  return 5000;
}

/**
 * Creates a Shadow-DOM top-layer toast region whose cards render scrollable multiline
 * bodies above a dedicated non-shrinking action row so long errors never clip buttons.
 */
export function createToastRegion(
  opts: ToastRegionOptions = {},
): ToastRegionHandle {
  const doc = opts.document ?? document;

  const host = doc.createElement("div");
  host.className = "kit-toast-host";

  let shadowRoot: ShadowRoot | null = null;
  if (typeof host.attachShadow === "function") {
    shadowRoot = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}`;
    shadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(host, doc);

  const region = doc.createElement("div");
  region.className = "kit-toast-region";
  region.setAttribute("aria-label", opts.ariaLabel ?? "Notifications");
  region.setAttribute("aria-live", "polite");
  region.hidden = true;

  const hasPopover = supportsPopover(region);
  if (hasPopover) {
    region.setAttribute("popover", "manual");
  } else if (region.style) {
    region.style.position = "fixed";
    region.style.zIndex = "2147483640";
  }

  const normalizeBottomOffset = (px: number | undefined): number =>
    typeof px === "number" && Number.isFinite(px) && px > 0 ? Math.round(px) : 0;

  const setBottomOffset = (px: number): void => {
    const offsetPx = normalizeBottomOffset(px);
    const cssValue = `${offsetPx}px`;
    if (host.style && typeof host.style.setProperty === "function") {
      host.style.setProperty("--kit-toast-bottom-offset", cssValue);
    }
    if (region.style && typeof region.style.setProperty === "function") {
      region.style.setProperty("--kit-toast-bottom-offset", cssValue);
    }
    region.setAttribute("data-kit-toast-bottom-offset", String(offsetPx));
  };

  if (opts.bottomOffsetPx !== undefined) {
    setBottomOffset(opts.bottomOffsetPx);
  }

  const maxVisible =
    typeof opts.maxVisible === "number" &&
    Number.isFinite(opts.maxVisible) &&
    opts.maxVisible >= 0
      ? Math.floor(opts.maxVisible)
      : 3;

  if (shadowRoot) {
    shadowRoot.appendChild(region);
  } else {
    host.appendChild(region);
  }

  const parent =
    opts.mountParent !== undefined
      ? opts.mountParent
      : typeof doc.body !== "undefined"
        ? doc.body
        : null;
  parent?.appendChild(host);

  interface ActiveToastRecord {
    id: string;
    dedupeKey: string;
    repeatCount: number;
    repeatBadge: HTMLElement;
    card: HTMLElement;
    timer: ReturnType<typeof setTimeout> | null;
    onDismiss?: () => void;
  }

  const items = new Map<string, ActiveToastRecord>();
  let popoverOpen = false;

  const syncRegionVisibility = (): void => {
    if (items.size === 0) {
      region.hidden = true;
      if (hasPopover && popoverOpen) {
        popoverOpen = false;
        (region as unknown as PopoverMethods).hidePopover?.();
      }
      return;
    }

    region.hidden = false;
    if (hasPopover) {
      const pop = region as unknown as PopoverMethods;
      if (popoverOpen) {
        // Re-promote to the very top of the browser top layer above any newly opened <dialog>.
        pop.hidePopover?.();
      }
      pop.showPopover?.();
      popoverOpen = true;
    }
  };

  const dismiss = (id: string): boolean => {
    const record = items.get(id);
    if (!record) {
      return false;
    }
    items.delete(id);
    if (record.timer !== null) {
      clearTimeout(record.timer);
    }
    if (typeof region.removeChild === "function" && record.card.parentNode === region) {
      region.removeChild(record.card);
    } else {
      record.card.remove?.();
    }
    syncRegionVisibility();
    record.onDismiss?.();
    return true;
  };

  const scheduleAutoDismiss = (
    id: string,
    durationMs: number,
  ): ReturnType<typeof setTimeout> | null => {
    if (durationMs <= 0) {
      return null;
    }
    const timer = setTimeout(() => {
      dismiss(id);
    }, durationMs);
    (timer as unknown as UnrefableTimer)?.unref?.();
    return timer;
  };

  const show = (toast: ToastOptions): ToastItemHandle => {
    // Never allow a tooltip to linger over an incoming toast notification.
    dismissKitTooltips(doc);

    const tone: ToastTone = toast.tone ?? "info";
    const cleanTitle = toast.title?.trim() ?? "";
    const dedupeKey = `${tone}\0${cleanTitle}\0${toast.message.trim()}`;
    const durationMs =
      toast.durationMs !== undefined
        ? toast.durationMs
        : defaultToastDurationMs(tone);

    const explicitId = toast.id?.trim() || "";
    let dedupeMatch: ActiveToastRecord | undefined;
    if (explicitId) {
      const existing = items.get(explicitId);
      if (existing) {
        if (existing.dedupeKey === dedupeKey) {
          dedupeMatch = existing;
        } else {
          dismiss(explicitId);
        }
      }
    } else {
      for (const candidate of items.values()) {
        if (candidate.dedupeKey === dedupeKey) {
          dedupeMatch = candidate;
          break;
        }
      }
    }

    if (dedupeMatch) {
      dedupeMatch.repeatCount += 1;
      dedupeMatch.card.setAttribute("data-kit-toast-count", String(dedupeMatch.repeatCount));
      dedupeMatch.repeatBadge.textContent = `×${dedupeMatch.repeatCount}`;
      dedupeMatch.repeatBadge.hidden = false;
      if (dedupeMatch.timer !== null) {
        clearTimeout(dedupeMatch.timer);
      }
      dedupeMatch.timer = scheduleAutoDismiss(dedupeMatch.id, durationMs);
      if (toast.onDismiss !== undefined && toast.onDismiss !== dedupeMatch.onDismiss) {
        const prevOnDismiss = dedupeMatch.onDismiss;
        const nextOnDismiss = toast.onDismiss;
        dedupeMatch.onDismiss = prevOnDismiss
          ? () => {
              prevOnDismiss();
              nextOnDismiss();
            }
          : nextOnDismiss;
      }
      // Refresh recency order so actively repeating toasts are not evicted first.
      items.delete(dedupeMatch.id);
      items.set(dedupeMatch.id, dedupeMatch);
      syncRegionVisibility();
      const matchedId = dedupeMatch.id;
      return {
        id: matchedId,
        element: dedupeMatch.card,
        dismiss: () => {
          dismiss(matchedId);
        },
      };
    }

    if (maxVisible > 0) {
      while (items.size >= maxVisible) {
        const oldestId = items.keys().next().value as string | undefined;
        if (!oldestId) {
          break;
        }
        dismiss(oldestId);
      }
    }

    const id = explicitId || `kit-toast-${++toastIdCounter}`;
    const isCompact = cleanTitle === "";
    const card = doc.createElement("div");
    card.className = isCompact
      ? `kit-toast kit-toast-${tone} kit-toast-compact`
      : `kit-toast kit-toast-${tone}`;
    card.setAttribute("role", tone === "danger" ? "alert" : "status");
    card.setAttribute("data-kit-toast-id", id);
    card.setAttribute("data-kit-toast-tone", tone);
    card.setAttribute("data-kit-toast-count", "1");

    const repeatBadge = doc.createElement("span");
    repeatBadge.className = "kit-toast-repeat";
    repeatBadge.setAttribute("aria-live", "off");
    repeatBadge.hidden = true;

    const dismissThis = (): void => {
      dismiss(id);
    };

    const dismissBtn = doc.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "kit-btn kit-btn-ghost kit-btn-icon kit-toast-dismiss";
    dismissBtn.setAttribute("aria-label", "Dismiss notification");
    dismissBtn.appendChild(createCloseIcon(doc));
    dismissBtn.addEventListener("click", dismissThis);

    const bodyEl = doc.createElement("div");
    bodyEl.className = "kit-toast-body";
    bodyEl.textContent = toast.message;

    if (isCompact) {
      const row = doc.createElement("div");
      row.className = "kit-toast-row";
      row.appendChild(bodyEl);
      row.appendChild(repeatBadge);
      row.appendChild(dismissBtn);
      card.appendChild(row);
    } else {
      const header = doc.createElement("div");
      header.className = "kit-toast-header";

      const titleEl = doc.createElement("strong");
      titleEl.className = "kit-toast-title";
      titleEl.textContent = cleanTitle;
      header.appendChild(titleEl);
      header.appendChild(repeatBadge);
      header.appendChild(dismissBtn);
      card.appendChild(header);
      card.appendChild(bodyEl);
    }

    const actions = toast.actions ?? [];
    if (actions.length > 0) {
      const actionsRow = doc.createElement("div");
      actionsRow.className = "kit-toast-actions";

      for (const action of actions) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = action.primary
          ? "kit-btn kit-btn-primary kit-toast-action-btn"
          : "kit-btn kit-toast-action-btn";
        btn.textContent = action.label;
        btn.addEventListener("click", () => {
          void action.onClick(dismissThis);
        });
        actionsRow.appendChild(btn);
      }

      card.appendChild(actionsRow);
    }

    const timer = scheduleAutoDismiss(id, durationMs);

    region.appendChild(card);
    items.set(id, {
      id,
      dedupeKey,
      repeatCount: 1,
      repeatBadge,
      card,
      timer,
      onDismiss: toast.onDismiss,
    });
    syncRegionVisibility();

    return {
      id,
      element: card,
      dismiss: dismissThis,
    };
  };

  const clear = (): void => {
    for (const id of [...items.keys()]) {
      dismiss(id);
    }
  };

  const handle: ToastRegionHandle = {
    element: host,
    shadowRoot,
    show,
    dismiss,
    clear,
    setBottomOffset,
    count: () => items.size,
    destroy: () => {
      clear();
      if (defaultToastRegions.get(doc) === handle) {
        defaultToastRegions.delete(doc);
      }
      detachThemeSync();
      region.remove?.();
      host.remove?.();
    },
  };

  return handle;
}

/**
 * Convenience helper that displays a toast in a lazily-created default top-layer
 * toast region scoped to the target document.
 */
export function showToast(
  toast: ToastOptions,
  opts: ToastRegionOptions = {},
): ToastItemHandle {
  const doc = opts.document ?? document;
  let region = defaultToastRegions.get(doc);
  if (!region) {
    region = createToastRegion(opts);
    defaultToastRegions.set(doc, region);
  } else if (opts.bottomOffsetPx !== undefined) {
    region.setBottomOffset(opts.bottomOffsetPx);
  }
  return region.show(toast);
}
