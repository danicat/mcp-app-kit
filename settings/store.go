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

// Package settings implements the two-tier non-secret UI/UX preference store
// for MCP Apps:
//
//   - General (global) preferences live under <DataDir>/settings.json
//     (${PLUGIN_DATA}/settings.json).
//   - Workspace (local override) preferences live under
//     <workspace>/.<app>/settings.json (gitignored, strictly when a workspace
//     is bound).
//
// Effective settings are resolved by shallow key-level merge:
//
//	defaults <- global <- workspace
//
// Never store API keys, tokens, or secrets in settings.json; credentials belong
// strictly in the auth package's .env store.
package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/danicat/mcp-app-kit/pathguard"
)

// Scope selects which preference tier a Save operation targets.
type Scope string

const (
	// ScopeGlobal targets user-wide general preferences (<DataDir>/settings.json).
	ScopeGlobal Scope = "global"

	// ScopeWorkspace targets workspace-local override preferences (<workspace>/.<app>/settings.json).
	ScopeWorkspace Scope = "workspace"

	// DefaultFilename is the canonical settings filename in both tiers.
	DefaultFilename = "settings.json"
)

// Options configures a two-tier Store.
type Options struct {
	// AppName identifies the dot-directory name under a bound workspace
	// (.<AppName>/settings.json). Must match [a-z0-9][a-z0-9_-]*.
	AppName string

	// DataDir is the writable user-wide plugin data directory (${PLUGIN_DATA})
	// where general preferences (<DataDir>/settings.json) are stored.
	DataDir string

	// PluginRoot is the optional read-only plugin install root. Writes resolving
	// inside PluginRoot are refused via pathguard.
	PluginRoot string

	// Defaults provides optional baseline preference key/value defaults merged
	// beneath global and workspace tiers.
	Defaults map[string]any
}

// Snapshot is the resolved two-tier preference state returned by Load, Save,
// and Reset operations.
type Snapshot struct {
	Defaults       map[string]any `json:"defaults"`
	Global         map[string]any `json:"global"`
	Workspace      map[string]any `json:"workspace"`
	Effective      map[string]any `json:"effective"`
	Overrides      []string       `json:"overrides"`
	GlobalPath     string         `json:"global_path"`
	WorkspacePath  string         `json:"workspace_path,omitempty"`
	WorkspaceBound bool           `json:"workspace_bound"`
}

// Store manages concurrency-safe two-tier preference persistence.
type Store struct {
	mu         sync.Mutex
	appName    string
	dataDir    string
	globalPath string
	defaults   map[string]any
	guard      *pathguard.Guard
}

// NewStore validates opts and initializes a two-tier preference Store.
func NewStore(opts Options) (*Store, error) {
	appName := strings.TrimSpace(opts.AppName)
	if err := validateAppName(appName); err != nil {
		return nil, err
	}
	dataDir := strings.TrimSpace(opts.DataDir)
	if dataDir == "" {
		return nil, errors.New("settings: DataDir must not be empty")
	}
	if strings.ContainsRune(dataDir, 0) {
		return nil, errors.New("settings: DataDir contains null byte")
	}

	absDataDir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("settings: resolve DataDir %q: %w", dataDir, err)
	}

	guard, err := pathguard.New(pathguard.Config{
		PluginRoot: strings.TrimSpace(opts.PluginRoot),
	})
	if err != nil {
		return nil, fmt.Errorf("settings: initialize pathguard: %w", err)
	}
	globalPath := filepath.Join(absDataDir, DefaultFilename)
	if err := guard.AssertNotPluginRoot(globalPath); err != nil {
		return nil, fmt.Errorf("settings: global settings path inside plugin root: %w", err)
	}

	defaults, err := cloneMap(opts.Defaults)
	if err != nil {
		return nil, fmt.Errorf("settings: clone defaults: %w", err)
	}

	return &Store{
		appName:    appName,
		dataDir:    absDataDir,
		globalPath: globalPath,
		defaults:   defaults,
		guard:      guard,
	}, nil
}

// GlobalPath returns the absolute path to the general preferences file.
func (s *Store) GlobalPath() string {
	return s.globalPath
}

// WorkspacePath resolves the confined local override path
// (<workspace>/.<app>/settings.json) for a bound workspace.
func (s *Store) WorkspacePath(workspace string) (string, error) {
	ws := strings.TrimSpace(workspace)
	if ws == "" {
		return "", errors.New("settings: workspace path is required for workspace-scoped preferences")
	}
	rel := filepath.Join("."+s.appName, DefaultFilename)
	resolved, err := s.guard.ResolveWrite(ws, rel)
	if err != nil {
		return "", fmt.Errorf("settings: resolve workspace settings path: %w", err)
	}
	return resolved, nil
}

// Load reads general preferences and (when workspace is non-empty) workspace
// override preferences, returning the merged Snapshot (defaults <- global <- workspace).
// Missing files are treated as empty maps; malformed JSON fails fast.
func (s *Store) Load(workspace string) (*Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked(workspace)
}

// Save merges patch into the selected tier (ScopeGlobal or ScopeWorkspace),
// writes the tier atomically, and returns the updated Snapshot.
// A nil value for a key in patch deletes that key from the target tier.
func (s *Store) Save(scope Scope, workspace string, patch map[string]any) (*Snapshot, error) {
	if scope != ScopeGlobal && scope != ScopeWorkspace {
		return nil, fmt.Errorf("settings: invalid scope %q (want %q or %q)", scope, ScopeGlobal, ScopeWorkspace)
	}
	if err := validatePatchKeys(patch); err != nil {
		return nil, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var targetPath string
	if scope == ScopeGlobal {
		if err := s.guard.AssertNotPluginRoot(s.globalPath); err != nil {
			return nil, fmt.Errorf("settings: global settings path inside plugin root: %w", err)
		}
		targetPath = s.globalPath
	} else {
		wsPath, err := s.WorkspacePath(workspace)
		if err != nil {
			return nil, err
		}
		targetPath = wsPath
	}

	current, err := readJSONObject(targetPath)
	if err != nil {
		return nil, err
	}

	for k, v := range patch {
		if v == nil {
			delete(current, k)
			continue
		}
		cloned, err := cloneValue(v)
		if err != nil {
			return nil, fmt.Errorf("settings: invalid value for key %q: %w", k, err)
		}
		current[k] = cloned
	}

	if err := writeJSONObject(targetPath, current); err != nil {
		return nil, err
	}

	return s.loadLocked(workspace)
}

// ResetWorkspaceKey removes a single key override from the bound workspace
// settings file so that key falls back cleanly to general -> defaults.
func (s *Store) ResetWorkspaceKey(workspace string, key string) (*Snapshot, error) {
	if strings.TrimSpace(key) == "" {
		return nil, errors.New("settings: key to reset must not be empty")
	}
	return s.Save(ScopeWorkspace, workspace, map[string]any{key: nil})
}

// ResetWorkspace clears all local overrides for the bound workspace so all keys
// inherit from general -> defaults.
func (s *Store) ResetWorkspace(workspace string) (*Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	wsPath, err := s.WorkspacePath(workspace)
	if err != nil {
		return nil, err
	}
	if err := writeJSONObject(wsPath, map[string]any{}); err != nil {
		return nil, err
	}
	return s.loadLocked(workspace)
}

func (s *Store) loadLocked(workspace string) (*Snapshot, error) {
	globalData, err := readJSONObject(s.globalPath)
	if err != nil {
		return nil, fmt.Errorf("settings: load global settings %q: %w", s.globalPath, err)
	}

	defaultsCopy, err := cloneMap(s.defaults)
	if err != nil {
		return nil, err
	}

	ws := strings.TrimSpace(workspace)
	wsBound := ws != ""
	wsData := map[string]any{}
	var wsPath string

	if wsBound {
		wsPath, err = s.WorkspacePath(ws)
		if err != nil {
			return nil, err
		}
		wsData, err = readJSONObject(wsPath)
		if err != nil {
			return nil, fmt.Errorf("settings: load workspace settings %q: %w", wsPath, err)
		}
	}

	effective := make(map[string]any, len(defaultsCopy)+len(globalData)+len(wsData))
	maps.Copy(effective, defaultsCopy)
	maps.Copy(effective, globalData)
	maps.Copy(effective, wsData)

	overrides := make([]string, 0, len(wsData))
	for k := range wsData {
		overrides = append(overrides, k)
	}
	slices.Sort(overrides)

	return &Snapshot{
		Defaults:       defaultsCopy,
		Global:         globalData,
		Workspace:      wsData,
		Effective:      effective,
		Overrides:      overrides,
		GlobalPath:     s.globalPath,
		WorkspacePath:  wsPath,
		WorkspaceBound: wsBound,
	}, nil
}

func validateAppName(name string) error {
	if name == "" {
		return errors.New("settings: AppName must not be empty")
	}
	if len(name) > 64 {
		return fmt.Errorf("settings: AppName %q exceeds 64 characters", name)
	}
	for i := range len(name) {
		c := name[i]
		isLower := c >= 'a' && c <= 'z'
		isDigit := c >= '0' && c <= '9'
		if i == 0 {
			if !isLower && !isDigit {
				return fmt.Errorf("settings: AppName %q must start with [a-z0-9]", name)
			}
			continue
		}
		if !isLower && !isDigit && c != '-' && c != '_' {
			return fmt.Errorf("settings: AppName %q contains invalid character %q (allowed: [a-z0-9_-])", name, c)
		}
	}
	return nil
}

func validatePatchKeys(patch map[string]any) error {
	for k := range patch {
		if strings.TrimSpace(k) == "" {
			return errors.New("settings: preference key must not be empty")
		}
		if strings.ContainsRune(k, 0) {
			return fmt.Errorf("settings: preference key %q contains null byte", k)
		}
	}
	return nil
}

func readJSONObject(path string) (map[string]any, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return map[string]any{}, nil
		}
		return nil, err
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return map[string]any{}, nil
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, fmt.Errorf("malformed JSON in %q: %w", path, err)
	}
	if obj == nil {
		return map[string]any{}, nil
	}
	return obj, nil
}

func writeJSONObject(path string, obj map[string]any) error {
	if obj == nil {
		obj = map[string]any{}
	}
	encoded, err := json.MarshalIndent(obj, "", "  ")
	if err != nil {
		return fmt.Errorf("settings: encode JSON for %q: %w", path, err)
	}
	encoded = append(encoded, '\n')
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("settings: create directory for %q: %w", path, err)
	}
	if err := pathguard.WriteFileAtomic(path, encoded, 0o600); err != nil {
		return fmt.Errorf("settings: write %q: %w", path, err)
	}
	return nil
}

func cloneMap(src map[string]any) (map[string]any, error) {
	if len(src) == 0 {
		return map[string]any{}, nil
	}
	raw, err := json.Marshal(src)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	if out == nil {
		return map[string]any{}, nil
	}
	return out, nil
}

func cloneValue(v any) (any, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var out any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}
