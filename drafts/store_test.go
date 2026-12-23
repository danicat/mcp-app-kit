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

package drafts

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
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

func TestStoreStrictWorkspaceAndUnboundIsolation(t *testing.T) {
	isolateTestEnv(t)

	base := t.TempDir()
	dataDir := filepath.Join(base, "plugin-data")
	wsA := filepath.Join(base, "repo-a")
	wsB := filepath.Join(base, "repo-b")
	for _, d := range []string{dataDir, wsA, wsB} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	store, err := NewStore(Options{
		AppName: "paint-studio",
		DataDir: dataDir,
	})
	if err != nil {
		t.Fatalf("NewStore() error: %v", err)
	}

	// 1. Save an unbound draft -> strictly under <DataDir>/drafts/
	unboundMeta, err := store.Save("", "untitled.psd", []byte("unbound-bytes"))
	if err != nil {
		t.Fatalf("Save(unbound) error: %v", err)
	}
	if unboundMeta.Scope != ScopeUnbound {
		t.Fatalf("unbound Scope = %q, want %q", unboundMeta.Scope, ScopeUnbound)
	}
	wantUnboundDir, err := filepath.EvalSymlinks(filepath.Join(dataDir, DefaultSubdir))
	if err != nil {
		t.Fatalf("EvalSymlinks(unboundDir): %v", err)
	}
	if filepath.Dir(unboundMeta.Path) != wantUnboundDir {
		t.Fatalf("unbound path dir = %q, want %q", filepath.Dir(unboundMeta.Path), wantUnboundDir)
	}

	// 2. Save drafts in two separate bound workspaces -> strictly under <ws>/.paint-studio/drafts/
	metaA, err := store.Save(wsA, "hero.psd", []byte("repo-a-bytes"))
	if err != nil {
		t.Fatalf("Save(wsA) error: %v", err)
	}
	if metaA.Scope != ScopeWorkspace {
		t.Fatalf("wsA Scope = %q, want %q", metaA.Scope, ScopeWorkspace)
	}
	metaB, err := store.Save(wsB, "banner.psd", []byte("repo-b-bytes"))
	if err != nil {
		t.Fatalf("Save(wsB) error: %v", err)
	}
	if metaB.Scope != ScopeWorkspace {
		t.Fatalf("wsB Scope = %q, want %q", metaB.Scope, ScopeWorkspace)
	}

	// 3. Verify zero cross-contamination across unbound, wsA, and wsB.
	unboundList, err := store.List("")
	if err != nil {
		t.Fatalf("List(unbound) error: %v", err)
	}
	if len(unboundList) != 1 || unboundList[0].Name != "untitled.psd" {
		t.Fatalf("List(unbound) = %+v, want only untitled.psd", unboundList)
	}

	listA, err := store.List(wsA)
	if err != nil {
		t.Fatalf("List(wsA) error: %v", err)
	}
	if len(listA) != 1 || listA[0].Name != "hero.psd" {
		t.Fatalf("List(wsA) = %+v, want only hero.psd", listA)
	}

	listB, err := store.List(wsB)
	if err != nil {
		t.Fatalf("List(wsB) error: %v", err)
	}
	if len(listB) != 1 || listB[0].Name != "banner.psd" {
		t.Fatalf("List(wsB) = %+v, want only banner.psd", listB)
	}

	// Cross-scope reads must return ErrNotFound.
	if _, _, err := store.Load(wsA, "untitled.psd"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Load(wsA, unbound draft) = %v, want ErrNotFound", err)
	}
	if _, _, err := store.Load(wsA, "banner.psd"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Load(wsA, wsB draft) = %v, want ErrNotFound", err)
	}
	if _, _, err := store.Load("", "hero.psd"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Load(unbound, wsA draft) = %v, want ErrNotFound", err)
	}

	// Correct scope reads return exact bytes.
	gotBytes, gotMeta, err := store.Load(wsA, "hero.psd")
	if err != nil || string(gotBytes) != "repo-a-bytes" || gotMeta.Scope != ScopeWorkspace {
		t.Fatalf("Load(wsA, hero.psd) = (%q, %+v, %v)", string(gotBytes), gotMeta, err)
	}

	// Latest + Delete + Clear strictly affect only the targeted scope.
	latest, ok, err := store.Latest(wsA)
	if err != nil || !ok || latest.Name != "hero.psd" {
		t.Fatalf("Latest(wsA) = (%+v, %v, %v), want hero.psd", latest, ok, err)
	}

	if err := store.Delete(wsA, "hero.psd"); err != nil {
		t.Fatalf("Delete(wsA, hero.psd) error: %v", err)
	}
	if _, ok, err := store.Latest(wsA); err != nil || ok {
		t.Fatalf("Latest(wsA) after Delete = (_, %v, %v), want false", ok, err)
	}
	// Unbound and wsB drafts remain untouched.
	if _, ok, err := store.Latest(""); err != nil || !ok {
		t.Fatalf("Latest(unbound) after Delete(wsA) = (_, %v, %v), want true", ok, err)
	}
	if _, ok, err := store.Latest(wsB); err != nil || !ok {
		t.Fatalf("Latest(wsB) after Delete(wsA) = (_, %v, %v), want true", ok, err)
	}

	if err := store.Clear(wsB); err != nil {
		t.Fatalf("Clear(wsB) error: %v", err)
	}
	if items, err := store.List(wsB); err != nil || len(items) != 0 {
		t.Fatalf("List(wsB) after Clear = (%+v, %v), want empty", items, err)
	}
	if items, err := store.List(""); err != nil || len(items) != 1 {
		t.Fatalf("List(unbound) after Clear(wsB) = (%+v, %v), want 1 item", items, err)
	}
}

func TestStoreValidationAndSecurityGuards(t *testing.T) {
	isolateTestEnv(t)

	base := t.TempDir()
	pluginRoot := filepath.Join(base, "plugin")
	dataDir := filepath.Join(base, "data")
	ws := filepath.Join(base, "ws")
	for _, d := range []string{pluginRoot, dataDir, ws} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	for _, badApp := range []string{"", "../evil", "Upper", "-dash", "@app", "[app", "a{b", strings.Repeat("a", 65)} {
		if _, err := NewStore(Options{AppName: badApp, DataDir: dataDir}); err == nil {
			t.Fatalf("NewStore(AppName=%q) = nil, want error", badApp)
		}
	}
	for _, okApp := range []string{"0a9z_-", strings.Repeat("a", 64)} {
		if _, err := NewStore(Options{AppName: okApp, DataDir: dataDir}); err != nil {
			t.Fatalf("NewStore(AppName=%q) = %v, want nil", okApp, err)
		}
	}
	if _, err := NewStore(Options{
		AppName:    "demo",
		DataDir:    filepath.Join(pluginRoot, "data"),
		PluginRoot: pluginRoot,
	}); err == nil {
		t.Fatal("NewStore(DataDir inside PluginRoot) = nil, want error")
	}

	store, err := NewStore(Options{
		AppName:    "demo",
		DataDir:    dataDir,
		PluginRoot: pluginRoot,
	})
	if err != nil {
		t.Fatalf("NewStore() error: %v", err)
	}

	for _, badName := range []string{"", "   ", ".", "..", "../escape.txt", "a/../../escape.txt", "/abs/file.txt", "a\x00b"} {
		if _, err := store.Save(ws, badName, []byte("x")); err == nil {
			t.Fatalf("Save(badName=%q) = nil, want error", badName)
		}
	}
	if _, err := store.Save(pluginRoot, "draft.md", []byte("x")); err == nil {
		t.Fatal("Save(workspace=PluginRoot) = nil, want error")
	}

	// List must skip transient atomic temp files and deterministically tie-break equal mtimes by Name.
	mB, err := store.Save(ws, "b.md", []byte("b"))
	if err != nil {
		t.Fatal(err)
	}
	mA, err := store.Save(ws, "a.md", []byte("a"))
	if err != nil {
		t.Fatal(err)
	}
	sameTime := time.Date(2026, 4, 1, 10, 0, 0, 0, time.UTC)
	for _, p := range []string{mA.Path, mB.Path} {
		if err := os.Chtimes(p, sameTime, sameTime); err != nil {
			t.Fatal(err)
		}
	}
	tmpPath := filepath.Join(filepath.Dir(mA.Path), ".a.md.tmp-12345")
	if err := os.WriteFile(tmpPath, []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	listed, err := store.List(ws)
	if err != nil {
		t.Fatalf("List(ws) error: %v", err)
	}
	if len(listed) != 2 || listed[0].Name != "a.md" || listed[1].Name != "b.md" {
		t.Fatalf("List(ws) = %+v, want [a.md, b.md] skipping .tmp- file", listed)
	}
}

func TestStoreConcurrentSaves(t *testing.T) {
	isolateTestEnv(t)

	base := t.TempDir()
	ws := filepath.Join(base, "ws")
	if err := os.MkdirAll(ws, 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := NewStore(Options{
		AppName: "race-drafts",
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
			name := fmt.Sprintf("draft-%d.md", id)
			if _, err := store.Save(ws, name, fmt.Appendf(nil, "ws-%d", id)); err != nil {
				t.Errorf("Save(ws, %s) error: %v", name, err)
			}
			if _, err := store.Save("", name, fmt.Appendf(nil, "unbound-%d", id)); err != nil {
				t.Errorf("Save(unbound, %s) error: %v", name, err)
			}
		}(i)
	}
	wg.Wait()

	wsList, err := store.List(ws)
	if err != nil || len(wsList) != 8 {
		t.Fatalf("List(ws) = (%d items, %v), want 8", len(wsList), err)
	}
	unboundList, err := store.List("")
	if err != nil || len(unboundList) != 8 {
		t.Fatalf("List(unbound) = (%d items, %v), want 8", len(unboundList), err)
	}
}
