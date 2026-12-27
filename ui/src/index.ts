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

export {
  applyTheme,
  applyHostContext,
  applyThemePreference,
  clearHostThemeVariables,
  connectAndBindTheme,
  syncHostThemeAttribute,
  type ThemeMode,
  type ThemePreference,
  type HostStyleVariables,
  type HostContextLike,
  type HostAppLike,
  type BindThemeOptions,
  type ApplyThemePreferenceOptions,
  type ThemeBindingHandle,
} from "./theme.js";

export {
  MIN_BIND_TOKEN_LEN,
  MAX_BIND_TOKEN_LEN,
  DEFAULT_BIND_REJECT_REASON,
  UNBOUND_AGENT_SAFETY_NOTICE,
  isValidBindToken,
  isScratchWorkspacePath,
  generateBindToken,
  formatConnectMessage,
  formatUnboundEnvelope,
  waitForBindToken,
  createWorkspaceBindControl,
  createConnectWorkspaceView,
  BindAbortedError,
  BindTimeoutError,
  BindRejectedError,
  type UnboundMode,
  type FormatUnboundEnvelopeOptions,
  type BoundWorkspacePayload,
  type BindWaitBurstResult,
  type WaitForBindTokenOptions,
  type SendMessageResult,
  type WorkspaceBindState,
  type WorkspaceBindControlOptions,
  type WorkspaceBindControlHandle,
  type ConnectWorkspaceViewOptions,
  type ConnectWorkspaceState,
  type ConnectWorkspaceViewHandle,
} from "./bind.js";

export {
  API_KEY_ENV_SNIPPET,
  AuthSetupController,
  createConfigureAISupportView,
  createConfigureAISupportDialog,
  openConfigureAISupport,
  ensureAIAuth,
  type AuthBackend,
  type AuthSetupTab,
  type AuthFeedbackKind,
  type AuthStatusSnapshot,
  type AuthSetupFeedback,
  type AuthSetupStateSnapshot,
  type EnterpriseConfigureResult,
  type RefreshAuthResult,
  type AuthSetupToolBridge,
  type AuthSetupControllerOptions,
  type OpenConfigureAISupportOptions,
  type ConfigureAISupportViewOptions,
  type ConfigureAISupportViewHandle,
  type ConfigureAISupportDialogOptions,
  type ConfigureAISupportDialogHandle,
} from "./auth-setup.js";

export {
  resolveEffectiveSettings,
  getScopedSettingValue,
  isWorkspaceOverridden,
  applySettingsPatch,
  resetWorkspaceOverrideKey,
  type SettingsScope,
  type TwoTierSettingsSnapshot,
  type ResolveEffectiveSettingsOptions,
} from "./settings.js";

export {
  attachDialogLightDismissFallback,
  renderAIAuthCard,
  renderWorkspaceOverrideIndicator,
  createSettingsDialog,
  type DialogLightDismissFallbackOptions,
  type SettingsScopeConfig,
  type SettingsThemePreviewConfig,
  type SettingsDialogOptions,
  type SettingsDialogHandle,
} from "./settings-dialog.js";

export {
  LoopbackFetchError,
  fetchLoopback,
  type LoopbackFetchCauseKind,
  type LoopbackFetchErrorOptions,
  type LoopbackFetchOptions,
} from "./loopback.js";

export {
  createInlineNoticeBanner,
  type InlineNoticeTone,
  type InlineNoticeAction,
  type InlineNoticeState,
  type InlineNoticeBannerOptions,
  type InlineNoticeBannerHandle,
} from "./notice-banner.js";

export {
  resolveDraftScope,
  formatWorkspaceDraftsDir,
  filterDraftsForScope,
  showDraftRecoveryBanner,
  type DraftScope,
  type DraftSummary,
  type DraftRecoveryBannerCallbacks,
} from "./drafts.js";

export {
  ModalStack,
  getDefaultModalStack,
  attachStackedDialogDismiss,
  createFormModal,
  type ModalStackEntry,
  type StackedDialogDismissOptions,
  type FormModalMode,
  type FormModalRunImmediatelyConfig,
  type FormModalSubmitContext,
  type FormModalOptions,
  type FormModalHandle,
} from "./modal.js";

export {
  KIT_DISMISS_TOOLTIPS_EVENT,
  dismissKitTooltips,
  initKitTooltips,
  createToastRegion,
  showToast,
  type KitTooltipPlacement,
  type KitTooltipsOptions,
  type KitTooltipsHandle,
  type ToastTone,
  type ToastAction,
  type ToastOptions,
  type ToastItemHandle,
  type ToastRegionOptions,
  type ToastRegionHandle,
} from "./feedback.js";

export {
  splitPathBreakSegments,
  formatPathWithSlashBreaks,
  createZone1FileActions,
  createFilePickerDialog,
  type ModalStackEntryLike,
  type ModalStackLike,
  type Zone1FileActionsShortcuts,
  type Zone1FileActionsDisabledPatch,
  type Zone1FileActionsOptions,
  type Zone1FileActionsHandle,
  type FilePickerMode,
  type FilePickerEntry,
  type FilePickerDirectoryListing,
  type FilePickerConfirmMeta,
  type FilePickerConfirmResult,
  type FilePickerOpenOptions,
  type FilePickerDialogOptions,
  type FilePickerDialogHandle,
} from "./file-picker.js";

export {
  normalizeModelId,
  isValidModelId,
  createModelSelector,
  type ModelSelectorMode,
  type ModelSelectorChangeState,
  type ModelTestResult,
  type ModelSelectorSnapshot,
  type ModelSelectorOptions,
  type ModelSelectorHandle,
} from "./model-picker.js";

export {
  isToolbarLayout,
  createResponsiveToolbar,
  createToolbarLayoutSetting,
  type ToolbarLayout,
  type ResponsiveToolbarOptions,
  type ResponsiveToolbarHandle,
  type ToolbarLayoutSnapshot,
  type ToolbarLayoutSettingOptions,
  type ToolbarLayoutSettingHandle,
} from "./toolbar.js";
