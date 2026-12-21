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

/** Preference tier: `"global"` (`${PLUGIN_DATA}/settings.json`) or `"workspace"` (`<workspace>/.<app>/settings.json`). */
export type SettingsScope = "global" | "workspace";

export interface TwoTierSettingsSnapshot<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly defaults: T;
  readonly global: Partial<T>;
  readonly workspace: Partial<T>;
  readonly effective: T;
  /** Sorted list of keys currently overridden at the workspace tier. */
  readonly overrides: readonly (keyof T & string)[];
  readonly workspaceBound: boolean;
  readonly globalPath?: string;
  readonly workspacePath?: string;
}

export interface ResolveEffectiveSettingsOptions {
  workspaceBound?: boolean;
  globalPath?: string;
  workspacePath?: string;
}

function stripUndefined<T extends Record<string, unknown>>(
  input?: Partial<T> | null,
): Partial<T> {
  const out: Record<string, unknown> = {};
  if (!input) {
    return out as Partial<T>;
  }
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as Partial<T>;
}

/**
 * Computes effective two-tier settings via shallow key-level merge:
 * `defaults <- global <- workspace` (only applying `workspace` when `workspaceBound` is true).
 */
export function resolveEffectiveSettings<
  T extends Record<string, unknown> = Record<string, unknown>,
>(
  defaults: T,
  globalPrefs?: Partial<T> | null,
  workspacePrefs?: Partial<T> | null,
  opts: ResolveEffectiveSettingsOptions = {},
): TwoTierSettingsSnapshot<T> {
  const workspaceBound = opts.workspaceBound ?? Boolean(workspacePrefs && Object.keys(workspacePrefs).length > 0);
  const cleanDefaults = { ...defaults };
  const cleanGlobal = stripUndefined(globalPrefs);
  const cleanWorkspace = workspaceBound ? stripUndefined(workspacePrefs) : ({} as Partial<T>);

  const effective = {
    ...cleanDefaults,
    ...cleanGlobal,
    ...cleanWorkspace,
  } as T;

  const overrides = (Object.keys(cleanWorkspace) as (keyof T & string)[]).sort();

  return {
    defaults: cleanDefaults,
    global: cleanGlobal,
    workspace: cleanWorkspace,
    effective,
    overrides,
    workspaceBound,
    globalPath: opts.globalPath,
    workspacePath: workspaceBound ? opts.workspacePath : undefined,
  };
}

/**
 * Returns the value to display in the Settings UI for `key` under the currently
 * selected `scope`:
 * - `"global"`: global value falling back to default
 * - `"workspace"`: workspace override falling back to global -> default
 */
export function getScopedSettingValue<
  T extends Record<string, unknown>,
  K extends keyof T & string,
>(
  snapshot: TwoTierSettingsSnapshot<T>,
  scope: SettingsScope,
  key: K,
): T[K] {
  if (scope === "workspace" && snapshot.workspaceBound) {
    if (Object.hasOwn(snapshot.workspace, key) && snapshot.workspace[key] !== undefined) {
      return snapshot.workspace[key] as T[K];
    }
  }
  if (Object.hasOwn(snapshot.global, key) && snapshot.global[key] !== undefined) {
    return snapshot.global[key] as T[K];
  }
  return snapshot.defaults[key];
}

/** Returns true if `key` currently has an explicit local workspace override. */
export function isWorkspaceOverridden<
  T extends Record<string, unknown>,
  K extends keyof T & string,
>(snapshot: TwoTierSettingsSnapshot<T>, key: K): boolean {
  return snapshot.workspaceBound && snapshot.overrides.includes(key);
}

/**
 * Applies a partial patch to either the `"global"` or `"workspace"` tier
 * (treating `null` or `undefined` values as deleting that key from the target tier)
 * and returns the newly resolved snapshot.
 */
export function applySettingsPatch<T extends Record<string, unknown>>(
  snapshot: TwoTierSettingsSnapshot<T>,
  scope: SettingsScope,
  patch: Partial<Record<keyof T & string, unknown>>,
): TwoTierSettingsSnapshot<T> {
  if (scope === "workspace" && !snapshot.workspaceBound) {
    throw new Error("Cannot save workspace-scoped settings when no workspace is bound.");
  }

  const nextGlobal: Record<string, unknown> = { ...snapshot.global };
  const nextWorkspace: Record<string, unknown> = { ...snapshot.workspace };
  const target = scope === "global" ? nextGlobal : nextWorkspace;

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null) {
      delete target[key];
    } else {
      target[key] = value;
    }
  }

  return resolveEffectiveSettings(
    snapshot.defaults,
    nextGlobal as Partial<T>,
    nextWorkspace as Partial<T>,
    {
      workspaceBound: snapshot.workspaceBound,
      globalPath: snapshot.globalPath,
      workspacePath: snapshot.workspacePath,
    },
  );
}

/**
 * Removes a single local workspace override so `key` inherits from General -> Defaults.
 */
export function resetWorkspaceOverrideKey<
  T extends Record<string, unknown>,
  K extends keyof T & string,
>(snapshot: TwoTierSettingsSnapshot<T>, key: K): TwoTierSettingsSnapshot<T> {
  return applySettingsPatch(snapshot, "workspace", {
    [key]: null,
  } as Partial<Record<keyof T & string, unknown>>);
}
