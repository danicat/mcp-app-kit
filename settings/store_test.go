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

package settings

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
)

func isolateTestEnv(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	home := filepath.Join(base, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatalf("mkdir isolated home: %v", err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(base, "xdg-config"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(base, "xdg-cache"))
	t.Setenv("LOCALAPPDATA", filepath.Join(base, "localappdata"))
	t.Setenv("APPDATA", filepath.Join(base, "appdata"))
	for _, key := range []string{
		"PLUGIN_DATA",
		"PLUGIN_ROOT",
		"CLOUDSDK_CONFIG",
		"GOOGLE_APPLICATION_CREDENTIALS",
		"GEMINI_API_KEY",
		"GOOGLE_API_KEY",
		"GOOGLE_CLOUD_PROJECT",
		"GOOGLE_CLOUD_LOCATION",
		"GOOGLE_GENAI_USE_VERTEXAI",
		"GOOGLE_GENAI_USE_ENTERPRISE",
	} {
		t.Setenv(key, "")
	}
	return home
}

func TestStoreTwoTierMergeAndOverrides(t *testing.T) {
	isolateTestEnv(t)

	base := t.TempDir()
	dataDir := filepath.Join(base, "data")
	wsDir := filepath.Join(base, "workspace")
	if err := os.MkdirAll(wsDir, 0o755); err != nil {
		t.Fatal(err)
	}

	store, err := NewStore(Options{
		AppName: "demo-app",
		DataDir: dataDir,
		Defaults: map[string]any{
			"theme":        "host",
			"show_hidden":  false,
			"toolbar_mode": "compact",
		},
	})
	if err != nil {
		t.Fatalf("NewStore() error: %v", err)
	}

	// 1. Unbound load returns defaults only with workspaceBound=false.
	snap, err := store.Load("")
	if err != nil {
		t.Fatalf("Load(unbound) error: %v", err)
	}
	if snap.WorkspaceBound {
		t.Fatal("WorkspaceBound = true, want false")
	}
	if snap.Effective["theme"] != "host" || snap.Effective["show_hidden"] != false {
		t.Fatalf("unexpected initial effective settings: %+v", snap.Effective)
	}
	if len(snap.Overrides) != 0 {
		t.Fatalf("Overrides = %v, want empty", snap.Overrides)
	}

	// 2. Saving to workspace scope while unbound must fail fast.
	if _, err := store.Save(ScopeWorkspace, "", map[string]any{"theme": "dark"}); err == nil {
		t.Fatal("Save(ScopeWorkspace, empty workspace) = nil, want error")
	}

	// 3. Save global preferences to <DataDir>/settings.json.
	snap, err = store.Save(ScopeGlobal, wsDir, map[string]any{
		"theme":        "dark",
		"toolbar_mode": "expanded",
	})
	if err != nil {
		t.Fatalf("Save(ScopeGlobal) error: %v", err)
	}
	if !snap.WorkspaceBound {
		t.Fatal("WorkspaceBound = false, want true")
	}
	if snap.Effective["theme"] != "dark" || snap.Effective["toolbar_mode"] != "expanded" || snap.Effective["show_hidden"] != false {
		t.Fatalf("effective after global save = %+v", snap.Effective)
	}
	if _, err := os.Stat(filepath.Join(dataDir, DefaultFilename)); err != nil {
		t.Fatalf("expected global settings.json to exist: %v", err)
	}

	// 4. Save workspace override to <workspace>/.demo-app/settings.json; local overrides global.
	snap, err = store.Save(ScopeWorkspace, wsDir, map[string]any{
		"theme":       "light",
		"show_hidden": true,
	})
	if err != nil {
		t.Fatalf("Save(ScopeWorkspace) error: %v", err)
	}
	if snap.Effective["theme"] != "light" {
		t.Fatalf("effective theme = %v, want light (workspace override)", snap.Effective["theme"])
	}
	if snap.Effective["show_hidden"] != true {
		t.Fatalf("effective show_hidden = %v, want true", snap.Effective["show_hidden"])
	}
	if snap.Effective["toolbar_mode"] != "expanded" {
		t.Fatalf("effective toolbar_mode = %v, want expanded (inherited from global)", snap.Effective["toolbar_mode"])
	}
	wantOverrides := []string{"show_hidden", "theme"}
	if !slices.Equal(snap.Overrides, wantOverrides) {
		t.Fatalf("Overrides = %v, want %v", snap.Overrides, wantOverrides)
	}
	if _, err := os.Stat(filepath.Join(wsDir, ".demo-app", DefaultFilename)); err != nil {
		t.Fatalf("expected workspace settings.json to exist: %v", err)
	}

	// 5. Reset single workspace key ("theme") -> reverts to global ("dark"), while "show_hidden" stays overridden.
	snap, err = store.ResetWorkspaceKey(wsDir, "theme")
	if err != nil {
		t.Fatalf("ResetWorkspaceKey(theme) error: %v", err)
	}
	if snap.Effective["theme"] != "dark" {
		t.Fatalf("effective theme after reset = %v, want dark (global)", snap.Effective["theme"])
	}
	if snap.Effective["show_hidden"] != true {
		t.Fatalf("effective show_hidden after single reset = %v, want true", snap.Effective["show_hidden"])
	}
	if !slices.Equal(snap.Overrides, []string{"show_hidden"}) {
		t.Fatalf("Overrides after single reset = %v, want [show_hidden]", snap.Overrides)
	}

	// 6. Reset all workspace overrides -> everything falls back to global <- defaults.
	snap, err = store.ResetWorkspace(wsDir)
	if err != nil {
		t.Fatalf("ResetWorkspace() error: %v", err)
	}
	if snap.Effective["show_hidden"] != false || snap.Effective["theme"] != "dark" {
		t.Fatalf("effective after ResetWorkspace = %+v", snap.Effective)
	}
	if len(snap.Overrides) != 0 {
		t.Fatalf("Overrides after ResetWorkspace = %v, want empty", snap.Overrides)
	}
}

func TestStoreValidationAndFailFast(t *testing.T) {
	isolateTestEnv(t)

	base := t.TempDir()
	pluginRoot := filepath.Join(base, "plugin")
	dataDir := filepath.Join(base, "data")
	wsDir := filepath.Join(base, "workspace")
	for _, d := range []string{pluginRoot, dataDir, wsDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// Invalid AppName rejected (including 65-char overflow and ASCII boundary neighbors).
	for _, bad := range []string{"", "../evil", "BadUpper", "-leading-dash", "has space", "@app", "[app", "a{b", strings.Repeat("a", 65)} {
		if _, err := NewStore(Options{AppName: bad, DataDir: dataDir}); err == nil {
			t.Fatalf("NewStore(AppName=%q) = nil, want error", bad)
		}
	}
	// Exact 64-char and [a-z0-9_-] boundary AppNames accepted.
	for _, okName := range []string{"0a9z_-", strings.Repeat("a", 64)} {
		if _, err := NewStore(Options{AppName: okName, DataDir: dataDir}); err != nil {
			t.Fatalf("NewStore(AppName=%q) = %v, want nil", okName, err)
		}
	}

	// DataDir inside PluginRoot rejected.
	if _, err := NewStore(Options{AppName: "demo", DataDir: filepath.Join(pluginRoot, "data"), PluginRoot: pluginRoot}); err == nil {
		t.Fatal("NewStore(DataDir inside PluginRoot) = nil, want error")
	}

	store, err := NewStore(Options{AppName: "demo", DataDir: dataDir, PluginRoot: pluginRoot})
	if err != nil {
		t.Fatalf("NewStore() error: %v", err)
	}

	// Invalid scope, empty/NUL keys, and empty ResetWorkspaceKey rejected.
	if _, err := store.Save(Scope("bogus"), wsDir, map[string]any{"a": 1}); err == nil {
		t.Fatal("Save(bogus scope) = nil, want error")
	}
	if _, err := store.Save(ScopeGlobal, wsDir, map[string]any{"   ": 1}); err == nil {
		t.Fatal("Save(blank key) = nil, want error")
	}
	if _, err := store.Save(ScopeGlobal, wsDir, map[string]any{"bad\x00key": 1}); err == nil {
		t.Fatal("Save(NUL key) = nil, want error")
	}
	if _, err := store.ResetWorkspaceKey(wsDir, "   "); err == nil {
		t.Fatal("ResetWorkspaceKey(blank key) = nil, want error")
	}

	// Workspace inside PluginRoot rejected.
	if _, err := store.Save(ScopeWorkspace, pluginRoot, map[string]any{"a": 1}); err == nil {
		t.Fatal("Save(ScopeWorkspace inside PluginRoot) = nil, want error")
	}

	// Malformed JSON fails fast (no silent fallback).
	if err := os.WriteFile(filepath.Join(dataDir, DefaultFilename), []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Load(""); err == nil {
		t.Fatal("Load() on malformed JSON = nil, want fail-fast error")
	}
}

func TestStoreConcurrentSaves(t *testing.T) {
	isolateTestEnv(t)

	base := t.TempDir()
	wsDir := filepath.Join(base, "ws")
	if err := os.MkdirAll(wsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := NewStore(Options{
		AppName: "race-app",
		DataDir: filepath.Join(base, "data"),
	})
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			key := fmt.Sprintf("k_%d", id)
			if _, err := store.Save(ScopeGlobal, wsDir, map[string]any{key: id}); err != nil {
				t.Errorf("Save(global, %s) error: %v", key, err)
			}
			if _, err := store.Save(ScopeWorkspace, wsDir, map[string]any{key: id * 10}); err != nil {
				t.Errorf("Save(workspace, %s) error: %v", key, err)
			}
		}(i)
	}
	wg.Wait()

	snap, err := store.Load(wsDir)
	if err != nil {
		t.Fatalf("Load() after concurrent saves: %v", err)
	}
	if len(snap.Overrides) != 8 {
		t.Fatalf("len(Overrides) = %d, want 8", len(snap.Overrides))
	}
}
