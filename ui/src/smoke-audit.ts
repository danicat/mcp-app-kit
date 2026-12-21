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

export type HtmlAuditSeverity = "error" | "warning";

export interface HtmlAuditIssue {
  code: string;
  severity: HtmlAuditSeverity;
  message: string;
  detail?: string;
}

export interface HtmlAuditOptions {
  /** Maximum permitted UTF-8 bundle size in bytes. Defaults to 10 MiB (10 * 1024 * 1024). */
  maxBytes?: number;
  /** Hostnames explicitly allowlisted in `_meta.ui.csp` for external URLs. Defaults to none. */
  allowedDomains?: readonly string[];
  /** Additional CSS custom properties known to be provided at runtime. */
  extraDefinedTokens?: readonly string[];
  /** Require opaque `--ui-surface-highest` and inverse tooltip tokens (`--ui-tooltip-bg`/`--ui-tooltip-fg`). Defaults to true. */
  requireKitTokens?: boolean;
  /** Require `container-type: inline-size` and a narrow `@container` rule (`<= 440px`). Defaults to true. */
  requireContainerQueries?: boolean;
  /** Require a Settings `<dialog closedby="any">` element (static HTML or runtime `createSettingsDialog` / `closedby="any"` creation in bundled JS). Defaults to false (still validates every static `<dialog>` that is present). */
  requireSettingsDialog?: boolean;
  /** Require explicit Light & Dark `[data-theme]` + `color-scheme` CSS rules. Defaults to true. */
  requireThemeRules?: boolean;
  /** Require `[hidden] { display: none !important; }` CSS rule (in `<style>` or Shadow-DOM JS). Defaults to true. */
  requireHiddenRule?: boolean;
  /** When true, treat `@layer kit` as an error instead of a warning. Defaults to false. */
  forbidLayeredKit?: boolean;
}

export interface HtmlAuditReport {
  ok: boolean;
  byteSize: number;
  definedTokens: string[];
  issues: HtmlAuditIssue[];
}

export const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;

/**
 * Standard CSS custom properties defined by the MCP Apps host specification (`McpUiStyleVariableKey`).
 */
export const STANDARD_MCP_HOST_TOKENS: readonly string[] = [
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
  "--font-sans",
  "--font-mono",
  "--font-weight-normal",
  "--font-weight-medium",
  "--font-weight-semibold",
  "--font-weight-bold",
  "--font-text-xs-size",
  "--font-text-sm-size",
  "--font-text-md-size",
  "--font-text-lg-size",
  "--font-heading-xs-size",
  "--font-heading-sm-size",
  "--font-heading-md-size",
  "--font-heading-lg-size",
  "--font-heading-xl-size",
  "--font-heading-2xl-size",
  "--font-heading-3xl-size",
  "--font-text-xs-line-height",
  "--font-text-sm-line-height",
  "--font-text-md-line-height",
  "--font-text-lg-line-height",
  "--font-heading-xs-line-height",
  "--font-heading-sm-line-height",
  "--font-heading-md-line-height",
  "--font-heading-lg-line-height",
  "--font-heading-xl-line-height",
  "--font-heading-2xl-line-height",
  "--font-heading-3xl-line-height",
  "--border-radius-xs",
  "--border-radius-sm",
  "--border-radius-md",
  "--border-radius-lg",
  "--border-radius-xl",
  "--border-radius-full",
  "--border-width-regular",
  "--shadow-hairline",
  "--shadow-sm",
  "--shadow-md",
  "--shadow-lg",
];

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripHtmlComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

function parseHtmlAndCss(html: string): {
  markupOnly: string;
  cssNoComments: string;
  scriptCode: string;
} {
  const htmlNoComments = stripHtmlComments(html);
  const cssBlocks: string[] = [];
  const scriptBlocks: string[] = [];

  // Single pass over <style> and <script> elements: collect <style> CSS and <script> JS, and strip both bodies from markup.
  const markupOnly = htmlNoComments.replace(
    /(<(style|script)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi,
    (_full, open: string, tag: string, body: string, close: string) => {
      const lowerTag = tag.toLowerCase();
      if (lowerTag === "style" && body) {
        cssBlocks.push(body);
      } else if (lowerTag === "script" && body) {
        scriptBlocks.push(body);
      }
      return `${open}${close}`;
    },
  );

  // Extract inline style="..." attributes strictly from HTML markup (never JS string literals).
  const inlineStyleRe = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match: RegExpExecArray | null;
  while ((match = inlineStyleRe.exec(markupOnly)) !== null) {
    const val = match[1] ?? match[2];
    if (val) {
      cssBlocks.push(val);
    }
  }

  return {
    markupOnly,
    cssNoComments: stripCssComments(cssBlocks.join("\n")),
    scriptCode: scriptBlocks.join("\n"),
  };
}

function extractDefinedCustomProperties(css: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const propRe = /(?:^|[;{\s])(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+)(?=[;}]|$)/gm;
  let match: RegExpExecArray | null;
  while ((match = propRe.exec(css)) !== null) {
    const name = match[1];
    const value = match[2]?.trim() ?? "";
    if (!name) {
      continue;
    }
    const existing = map.get(name);
    if (existing) {
      existing.push(value);
    } else {
      map.set(name, [value]);
    }
  }
  return map;
}

interface ParsedVarCall {
  name: string;
  fallback: string | null;
  raw: string;
}

function findTopLevelVarCalls(input: string): ParsedVarCall[] {
  const results: ParsedVarCall[] = [];
  const lower = input.toLowerCase();
  let i = 0;

  while (i < input.length) {
    const idx = lower.indexOf("var(", i);
    if (idx === -1) {
      break;
    }
    // Ensure `var(` is not part of a longer identifier like `myvar(`
    if (idx > 0 && /[A-Za-z0-9_-]/.test(input[idx - 1]!)) {
      i = idx + 4;
      continue;
    }

    let depth = 1;
    let j = idx + 4;
    let firstComma = -1;
    while (j < input.length && depth > 0) {
      const ch = input[j];
      if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
      } else if (ch === "," && depth === 1 && firstComma === -1) {
        firstComma = j;
      }
      j++;
    }

    if (depth !== 0) {
      // Malformed unclosed var(
      i = idx + 4;
      continue;
    }

    const inner = input.slice(idx + 4, j - 1);
    const raw = input.slice(idx, j);
    if (firstComma === -1) {
      results.push({ name: inner.trim(), fallback: null, raw });
    } else {
      const name = input.slice(idx + 4, firstComma).trim();
      const fallback = input.slice(firstComma + 1, j - 1).trim();
      results.push({ name, fallback, raw });
    }

    i = j;
  }

  return results;
}

function validateVarCalls(
  css: string,
  knownTokens: Set<string>,
  issues: HtmlAuditIssue[],
): void {
  const reported = new Set<string>();

  const inspect = (fragment: string): void => {
    const calls = findTopLevelVarCalls(fragment);
    for (const call of calls) {
      const isKnown = knownTokens.has(call.name);
      const hasNonEmptyFallback =
        call.fallback !== null && call.fallback.trim().length > 0;

      if (!isKnown && !hasNonEmptyFallback) {
        const key = `${call.name}::${call.raw}`;
        if (!reported.has(key)) {
          reported.add(key);
          issues.push({
            code: "UNDEFINED_CSS_VAR",
            severity: "error",
            message: `Undefined CSS custom property ${call.name} without a fallback.`,
            detail: call.raw,
          });
        }
      }

      if (call.fallback !== null && call.fallback.length > 0) {
        inspect(call.fallback);
      }
    }
  };

  inspect(css);
}

function isAllowedExternalUrl(rawUrl: string, allowedDomains: readonly string[]): boolean {
  const trimmed = rawUrl.trim().replace(/^["']|["']$/g, "");
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  ) {
    return true;
  }
  const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\//i.test(normalized)) {
    return true;
  }
  try {
    const parsed = new URL(normalized);
    return allowedDomains.some((domain) => {
      const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (!clean) {
        return false;
      }
      const host = parsed.hostname.toLowerCase();
      return host === clean || host.endsWith(`.${clean}`);
    });
  } catch {
    return false;
  }
}

function checkExternalUrls(
  htmlNoComments: string,
  cssNoComments: string,
  allowedDomains: readonly string[],
  issues: HtmlAuditIssue[],
): void {
  const attrPatterns: { tag: string; re: RegExp }[] = [
    { tag: "<script src>", re: /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi },
    { tag: "<link href>", re: /<link\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi },
    { tag: "<img src>", re: /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi },
    { tag: "<iframe src>", re: /<iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi },
  ];

  for (const { tag, re } of attrPatterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(htmlNoComments)) !== null) {
      const url = match[1] ?? match[2] ?? "";
      if (!isAllowedExternalUrl(url, allowedDomains)) {
        issues.push({
          code: "EXTERNAL_CDN_URL",
          severity: "error",
          message: `Unapproved external URL in ${tag}: ${url}`,
          detail: url,
        });
      }
    }
  }

  const cssUrlRe = /url\(\s*([^)]+?)\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = cssUrlRe.exec(cssNoComments)) !== null) {
    const url = (match[1] ?? "").trim().replace(/^["']|["']$/g, "");
    if (!isAllowedExternalUrl(url, allowedDomains)) {
      issues.push({
        code: "EXTERNAL_CDN_URL",
        severity: "error",
        message: `Unapproved external URL in CSS url(): ${url}`,
        detail: url,
      });
    }
  }

  const cssImportRe = /@import\s+(?:url\(\s*)?["']([^"']+)["']/gi;
  while ((match = cssImportRe.exec(cssNoComments)) !== null) {
    const url = match[1] ?? "";
    if (!isAllowedExternalUrl(url, allowedDomains)) {
      issues.push({
        code: "EXTERNAL_CDN_URL",
        severity: "error",
        message: `Unapproved external URL in CSS @import: ${url}`,
        detail: url,
      });
    }
  }
}

function checkAnchorDownloadAttr(markupOnly: string, issues: HtmlAuditIssue[]): void {
  const downloadAnchorRe = /<a\b[^>]*\bdownload(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=[\s>])/gi;
  if (downloadAnchorRe.test(markupOnly)) {
    issues.push({
      code: "DOWNLOAD_ATTR_SWALLOWED",
      severity: "warning",
      message:
        'HTML contains <a download>, which sandboxed MCP App webviews silently swallow. Route file saves through a server-side MCP tool using pathguard and return the written path.',
    });
  }
}

function checkDuplicateSvgIds(htmlNoComments: string, issues: HtmlAuditIssue[]): void {
  const seen = new Map<string, number>();
  const svgRe = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
  const defIdRe =
    /<(?:filter|linearGradient|radialGradient|clipPath|mask)\b[^>]*\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;

  let svgMatch: RegExpExecArray | null;
  while ((svgMatch = svgRe.exec(htmlNoComments)) !== null) {
    const block = svgMatch[0];
    defIdRe.lastIndex = 0;
    let idMatch: RegExpExecArray | null;
    while ((idMatch = defIdRe.exec(block)) !== null) {
      const id = idMatch[1] ?? idMatch[2];
      if (!id) {
        continue;
      }
      const count = (seen.get(id) ?? 0) + 1;
      seen.set(id, count);
      if (count === 2) {
        issues.push({
          code: "DUPLICATE_SVG_ID",
          severity: "error",
          message: `Duplicate SVG definition id="${id}" breaks rendering when repeated.`,
          detail: id,
        });
      }
    }
  }
}

const EMOJI_RE = /\p{Extended_Pictographic}/u;

function checkOsEmojisInButtonsAndToolbars(
  htmlNoComments: string,
  issues: HtmlAuditIssue[],
): void {
  const controlPatterns = [
    /<button\b[^>]*>([\s\S]*?)<\/button>/gi,
    /<a\b[^>]*\brole\s*=\s*["']button["'][^>]*>([\s\S]*?)<\/a>/gi,
    /<[a-z0-9-]+\b[^>]*\bclass\s*=\s*["'][^"']*(?:toolbar|icon|kit-zone-header)[^"']*["'][^>]*>([\s\S]*?)<\/[a-z0-9-]+>/gi,
  ];

  const reported = new Set<string>();
  for (const re of controlPatterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(htmlNoComments)) !== null) {
      const inner = (match[1] ?? "")
        .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, "")
        .replace(/<[^>]+>/g, " ")
        .trim();
      const emojiMatch = EMOJI_RE.exec(inner);
      if (emojiMatch) {
        const key = `${emojiMatch[0]}::${inner}`;
        if (!reported.has(key)) {
          reported.add(key);
          issues.push({
            code: "OS_EMOJI_IN_UI",
            severity: "error",
            message: `OS emoji "${emojiMatch[0]}" found inside button or toolbar UI; use inline 24x24 monochrome SVG icons instead.`,
            detail: inner,
          });
        }
      }
    }
  }
}

function isTranslucentValue(value: string): boolean {
  const lower = value.toLowerCase();
  if (lower === "transparent") {
    return true;
  }
  if (lower.includes("--color-background-tertiary")) {
    return true;
  }
  const rgbaMatch = /rgba\(\s*[^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/.exec(lower);
  if (rgbaMatch && rgbaMatch[1] !== undefined) {
    const alpha = Number(rgbaMatch[1]);
    if (!Number.isNaN(alpha) && alpha < 1) {
      return true;
    }
  }
  return false;
}

function hasRuntimeSettingsDialog(scriptCode: string): boolean {
  if (!scriptCode) {
    return false;
  }
  const setsClosedByAny =
    /setAttribute\s*\(\s*["']closedby["']\s*,\s*["']any["']\s*\)/i.test(scriptCode) ||
    /\.closedBy\s*=\s*["']any["']/i.test(scriptCode) ||
    /<dialog\b[^>]*\bclosedby\s*=\s*(?:"any"|'any'|any\b)/i.test(scriptCode);
  const mountsKitSettingsDialog =
    /\bkit-settings-dialog\b/.test(scriptCode) &&
    /(?:createElement\s*\(\s*["']dialog["']\s*\)|<dialog\b|createSettingsDialog|attachShadow)/i.test(
      scriptCode,
    );
  const mountsShadowDialog =
    /attachShadow\s*\(/i.test(scriptCode) &&
    /(?:createElement\s*\(\s*["']dialog["']\s*\)|<dialog\b)/i.test(scriptCode) &&
    /closedby/i.test(scriptCode);
  return setsClosedByAny || mountsKitSettingsDialog || mountsShadowDialog;
}

function checkKitTokensAndContainerAndDialog(
  htmlNoComments: string,
  cssNoComments: string,
  scriptCode: string,
  definedProps: Map<string, string[]>,
  opts: HtmlAuditOptions,
  issues: HtmlAuditIssue[],
): void {
  const requireKitTokens = opts.requireKitTokens ?? true;
  const requireContainerQueries = opts.requireContainerQueries ?? true;
  const requireThemeRules = opts.requireThemeRules ?? true;
  const requireHiddenRule = opts.requireHiddenRule ?? true;

  // 0. Flag deprecated @layer kit (unlayered host CSS resets override layered rules)
  if (/@layer\s+kit\b/i.test(cssNoComments)) {
    issues.push({
      code: "LAYERED_KIT_CSS",
      severity: opts.forbidLayeredKit ? "error" : "warning",
      message:
        "@layer kit rules lose to unlayered host resets (* { margin: 0; padding: 0; }); use unlayered .kit-* rules or Shadow DOM isolation.",
    });
  }

  // 0b. [hidden] { display: none !important; } rule guard
  if (requireHiddenRule) {
    const hiddenRuleRe = /\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important/i;
    if (!hiddenRuleRe.test(cssNoComments) && !hiddenRuleRe.test(scriptCode)) {
      issues.push({
        code: "MISSING_HIDDEN_RULE",
        severity: "error",
        message: "Missing required [hidden] { display: none !important; } CSS rule.",
      });
    }
  }

  // 1. Opaque --ui-surface-highest and inverse tooltip tokens
  const surfaceHighestValues = definedProps.get("--ui-surface-highest");
  if (surfaceHighestValues) {
    for (const val of surfaceHighestValues) {
      if (isTranslucentValue(val)) {
        issues.push({
          code: "TRANSLUCENT_SURFACE_HIGHEST",
          severity: "error",
          message:
            "--ui-surface-highest must derive from opaque --ui-surface, never translucent --color-background-tertiary or alpha values.",
          detail: val,
        });
      }
    }
  } else if (requireKitTokens) {
    issues.push({
      code: "MISSING_REQUIRED_TOKEN",
      severity: "error",
      message: "Missing required opaque surface token --ui-surface-highest.",
    });
  }

  for (const token of ["--ui-tooltip-bg", "--ui-tooltip-fg"] as const) {
    const values = definedProps.get(token);
    if (values) {
      for (const val of values) {
        if (isTranslucentValue(val)) {
          issues.push({
            code: "TRANSLUCENT_TOOLTIP",
            severity: "error",
            message: `${token} must be 100% opaque.`,
            detail: val,
          });
        }
      }
    } else if (requireKitTokens) {
      issues.push({
        code: "MISSING_REQUIRED_TOKEN",
        severity: "error",
        message: `Missing required opaque inverse tooltip token ${token}.`,
      });
    }
  }

  // 2. Narrow @container query rules
  if (requireContainerQueries) {
    const hasContainerType = /container-type\s*:\s*(?:inline-size|size)\b/i.test(
      cssNoComments,
    );
    const containerRuleRe =
      /@container[^{]*\(\s*(?:max-width\s*:\s*([0-9.]+)px|width\s*<=\s*([0-9.]+)px)\s*\)/gi;
    let hasNarrowContainerRule = false;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = containerRuleRe.exec(cssNoComments)) !== null) {
      const px = Number(cMatch[1] ?? cMatch[2]);
      if (!Number.isNaN(px) && px <= 440) {
        hasNarrowContainerRule = true;
        break;
      }
    }
    if (!hasContainerType || !hasNarrowContainerRule) {
      issues.push({
        code: "MISSING_CONTAINER_QUERY",
        severity: "error",
        message:
          "Missing CSS container query setup (requires container-type: inline-size and an @container rule covering <= 440px).",
      });
    }
  }

  // 3. Light & Dark theme rules (minified-safe for quoted or unquoted attribute values)
  if (requireThemeRules) {
    const hasLight = /\[data-theme\s*=\s*(?:"light"|'light'|light)\]/i.test(cssNoComments);
    const hasDark = /\[data-theme\s*=\s*(?:"dark"|'dark'|dark)\]/i.test(cssNoComments);
    const hasColorScheme = /color-scheme\s*:/i.test(cssNoComments);
    if (!hasLight || !hasDark || !hasColorScheme) {
      issues.push({
        code: "MISSING_THEME_RULES",
        severity: "error",
        message:
          'Missing explicit Light and Dark theme CSS rules ([data-theme="light"], [data-theme="dark"], and color-scheme).',
      });
    }
  }

  // 4. Settings <dialog closedby="any"> markup and backdrop styling
  const dialogTagRe = /<dialog\b([^>]*)>/gi;
  let dialogCount = 0;
  let dMatch: RegExpExecArray | null;
  while ((dMatch = dialogTagRe.exec(htmlNoComments)) !== null) {
    dialogCount++;
    const attrs = dMatch[1] ?? "";
    const hasClosedByAny = /\bclosedby\s*=\s*(?:"any"|'any'|any\b)/i.test(attrs);
    const hasAccessibleName =
      /\baria-labelledby\s*=\s*(?:"[^"]+"|'[^']+'|[^\s>]+)/i.test(attrs) ||
      /\baria-label\s*=\s*(?:"[^"]+"|'[^']+'|[^\s>]+)/i.test(attrs);

    if (!hasClosedByAny) {
      issues.push({
        code: "INVALID_SETTINGS_DIALOG",
        severity: "error",
        message: 'Settings <dialog> must declare closedby="any" for light-dismiss.',
        detail: dMatch[0],
      });
    }
    if (!hasAccessibleName) {
      issues.push({
        code: "INVALID_SETTINGS_DIALOG",
        severity: "error",
        message: "Settings <dialog> must declare aria-labelledby or aria-label.",
        detail: dMatch[0],
      });
    }
  }

  const hasDynamicDialog = hasRuntimeSettingsDialog(scriptCode);

  if (opts.requireSettingsDialog && dialogCount === 0 && !hasDynamicDialog) {
    issues.push({
      code: "MISSING_SETTINGS_DIALOG",
      severity: "error",
      message: 'Expected a native Settings <dialog closedby="any"> element.',
    });
  }

  const hasBackdropStyle =
    /::backdrop\b/i.test(cssNoComments) ||
    (hasDynamicDialog && /::backdrop\b/i.test(scriptCode));

  if (
    (dialogCount > 0 || hasDynamicDialog || opts.requireSettingsDialog) &&
    !hasBackdropStyle
  ) {
    issues.push({
      code: "INVALID_SETTINGS_DIALOG",
      severity: "error",
      message: "Settings <dialog> requires ::backdrop CSS styling for modal input blocking.",
    });
  }
}

/**
 * Single-pass, minified-safe static HTML + CSS bundle auditor for MCP Apps.
 * Pure JS with zero Node.js built-in imports.
 */
export function auditHtmlBundle(
  html: string,
  opts: HtmlAuditOptions = {},
): HtmlAuditReport {
  const issues: HtmlAuditIssue[] = [];
  const maxBytes = opts.maxBytes ?? MAX_BUNDLE_BYTES;
  const byteSize = new TextEncoder().encode(html).byteLength;

  if (byteSize > maxBytes) {
    issues.push({
      code: "BUNDLE_TOO_LARGE",
      severity: "error",
      message: `HTML bundle size (${byteSize} bytes) exceeds the ${maxBytes}-byte limit.`,
      detail: `${byteSize} > ${maxBytes}`,
    });
  }

  const { markupOnly, cssNoComments, scriptCode } = parseHtmlAndCss(html);

  const definedProps = extractDefinedCustomProperties(cssNoComments);
  const knownTokens = new Set<string>([
    ...STANDARD_MCP_HOST_TOKENS,
    ...definedProps.keys(),
    ...(opts.extraDefinedTokens ?? []),
  ]);

  validateVarCalls(cssNoComments, knownTokens, issues);
  checkExternalUrls(
    markupOnly,
    cssNoComments,
    opts.allowedDomains ?? [],
    issues,
  );
  checkDuplicateSvgIds(markupOnly, issues);
  checkAnchorDownloadAttr(markupOnly, issues);
  checkOsEmojisInButtonsAndToolbars(markupOnly, issues);
  checkKitTokensAndContainerAndDialog(
    markupOnly,
    cssNoComments,
    scriptCode,
    definedProps,
    opts,
    issues,
  );

  const hasErrors = issues.some((issue) => issue.severity === "error");
  return {
    ok: !hasErrors,
    byteSize,
    definedTokens: Array.from(definedProps.keys()).sort(),
    issues,
  };
}
