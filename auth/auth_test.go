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

package auth_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danicat/mcp-app-kit/auth"
	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/danicat/mcp-app-kit/pathguard"
	"github.com/modelcontextprotocol/go-sdk/mcp"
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

func newTestProvider(probe func(context.Context, auth.Snapshot) error) auth.Provider {
	return auth.StaticProvider{
		Classifier: auth.ClassifyGemini,
		Prober:     probe,
	}
}

func newTestStore(t *testing.T, opts ...func(*auth.StoreOptions)) *auth.Store {
	t.Helper()
	dataDir := filepath.Join(t.TempDir(), "plugin-data")
	cfg := auth.StoreOptions{
		DataDir:     dataDir,
		ManagedKeys: auth.DefaultGeminiManagedKeys(),
		Provider:    newTestProvider(func(context.Context, auth.Snapshot) error { return nil }),
	}
	for _, fn := range opts {
		fn(&cfg)
	}
	store, err := auth.NewStore(cfg)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	return store
}

func TestNewStoreValidation(t *testing.T) {
	isolateTestEnv(t)
	dir := t.TempDir()
	prov := newTestProvider(nil)

	if _, err := auth.NewStore(auth.StoreOptions{ManagedKeys: auth.DefaultGeminiManagedKeys(), Provider: prov}); err == nil {
		t.Fatal("expected error for empty DataDir")
	}
	defaultStore, err := auth.NewStore(auth.StoreOptions{DataDir: filepath.Join(dir, "default-keys"), Provider: prov})
	if err != nil {
		t.Fatalf("expected empty ManagedKeys to default to Gemini keys, got error: %v", err)
	}
	if err := defaultStore.WriteKeys(map[string]string{auth.EnvCloudProject: "default-proj"}, nil); err != nil {
		t.Fatalf("default ManagedKeys should accept GOOGLE_CLOUD_PROJECT: %v", err)
	}
	if err := defaultStore.WriteKeys(map[string]string{"UNMANAGED": "x"}, nil); err == nil {
		t.Fatal("default ManagedKeys should reject unmanaged keys")
	}
	if _, err := auth.NewStore(auth.StoreOptions{DataDir: dir, ManagedKeys: []string{"BAD KEY"}, Provider: prov}); err == nil {
		t.Fatal("expected error for invalid managed key")
	}
	if _, err := auth.NewStore(auth.StoreOptions{DataDir: dir, ManagedKeys: auth.DefaultGeminiManagedKeys()}); err == nil {
		t.Fatal("expected error for nil Provider")
	}

	pluginRoot := filepath.Join(dir, "plugin-root")
	if err := os.MkdirAll(pluginRoot, 0o755); err != nil {
		t.Fatalf("mkdir pluginRoot: %v", err)
	}
	guard, err := pathguard.New(pathguard.Config{PluginRoot: pluginRoot})
	if err != nil {
		t.Fatalf("pathguard.New: %v", err)
	}
	if _, err := auth.NewStore(auth.StoreOptions{
		DataDir:     filepath.Join(pluginRoot, "data"),
		ManagedKeys: auth.DefaultGeminiManagedKeys(),
		Provider:    prov,
		Guard:       guard,
	}); err == nil {
		t.Fatal("expected error when DataDir is inside PLUGIN_ROOT")
	}
}

func TestStoreIsolationAndNoGlobalEnvMutation(t *testing.T) {
	isolateTestEnv(t)
	t.Setenv(auth.EnvGeminiAPIKey, "host-env-secret-value")
	t.Setenv(auth.EnvCloudProject, "host-env-project")

	store := newTestStore(t)
	if store.EnvExists() {
		t.Fatal("expected EnvExists=false before file exists")
	}
	if got := store.Snapshot().Get(auth.EnvGeminiAPIKey); got != "" {
		t.Fatalf("Store leaked os.Environ key: %q", got)
	}
	if store.Status().Configured {
		t.Fatal("expected unconfigured status when .env does not exist")
	}

	if err := store.InitEnvFile(); err != nil {
		t.Fatalf("InitEnvFile: %v", err)
	}
	if !store.EnvExists() {
		t.Fatal("expected EnvExists=true after InitEnvFile")
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(store.EnvPath())
		if err != nil {
			t.Fatalf("stat .env: %v", err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf(".env mode = %o, want 0600", perm)
		}
	}

	// Write unmanaged key directly to .env and ensure InitEnvFile and WriteKeys preserve it.
	raw := "# Custom comment\nUNMANAGED_SETTING=keep-me\nexport GEMINI_API_KEY=\"test-secret-value\"\n"
	if err := os.WriteFile(store.EnvPath(), []byte(raw), 0o600); err != nil {
		t.Fatalf("write .env: %v", err)
	}
	if err := store.InitEnvFile(); err != nil {
		t.Fatalf("second InitEnvFile: %v", err)
	}

	snap, err := store.Reload()
	if err != nil {
		t.Fatalf("Reload: %v", err)
	}
	if snap.Has("UNMANAGED_SETTING") {
		t.Fatal("Snapshot should ignore unmanaged keys")
	}
	if got := snap.Get(auth.EnvGeminiAPIKey); got != "test-secret-value" {
		t.Fatalf("GEMINI_API_KEY = %q, want %q", got, "test-secret-value")
	}

	if err := store.WriteKeys(map[string]string{
		auth.EnvCloudProject: "file-project",
	}, nil); err != nil {
		t.Fatalf("WriteKeys: %v", err)
	}

	// Verify host process env was never mutated.
	if got := os.Getenv(auth.EnvCloudProject); got != "host-env-project" {
		t.Fatalf("process env GOOGLE_CLOUD_PROJECT mutated to %q", got)
	}

	disk, err := os.ReadFile(store.EnvPath())
	if err != nil {
		t.Fatalf("read .env: %v", err)
	}
	content := string(disk)
	if !strings.Contains(content, "# Custom comment") || !strings.Contains(content, "UNMANAGED_SETTING=keep-me") {
		t.Fatalf("unmanaged lines not preserved:\n%s", content)
	}
}

func TestStoreWriteKeysValidationAndReloadHook(t *testing.T) {
	isolateTestEnv(t)
	var reloaded atomic.Int32
	store := newTestStore(t, func(o *auth.StoreOptions) {
		o.OnReload = func(auth.Snapshot) error {
			reloaded.Add(1)
			return nil
		}
	})

	if err := store.WriteKeys(map[string]string{"UNMANAGED": "x"}, nil); err == nil {
		t.Fatal("expected error writing unmanaged key")
	}
	if err := store.WriteKeys(nil, []string{"UNMANAGED"}); err == nil {
		t.Fatal("expected error removing unmanaged key")
	}
	if err := store.WriteKeys(map[string]string{auth.EnvGeminiAPIKey: "line1\nline2"}, nil); err == nil {
		t.Fatal("expected error for newline in value")
	}

	// Values containing spaces, quotes, and # must round-trip losslessly.
	special := `test "secret" # value = 1`
	if err := store.WriteKeys(map[string]string{auth.EnvGeminiAPIKey: special}, nil); err != nil {
		t.Fatalf("WriteKeys special: %v", err)
	}
	if got := store.Snapshot().Get(auth.EnvGeminiAPIKey); got != special {
		t.Fatalf("round-trip value = %q, want %q", got, special)
	}
	if reloaded.Load() != 1 {
		t.Fatalf("OnReload count = %d, want 1", reloaded.Load())
	}

	if err := store.WriteKeys(nil, []string{auth.EnvGeminiAPIKey}); err != nil {
		t.Fatalf("WriteKeys removal: %v", err)
	}
	if store.Snapshot().Has(auth.EnvGeminiAPIKey) {
		t.Fatal("expected GEMINI_API_KEY to be removed")
	}
}

func TestClassifyGemini(t *testing.T) {
	isolateTestEnv(t)
	cases := []struct {
		name           string
		values         map[string]string
		wantConfigured bool
		wantBackend    auth.Backend
		wantSource     string
		wantProject    string
		wantLocation   string
	}{
		{
			name:           "empty",
			values:         nil,
			wantConfigured: false,
			wantBackend:    auth.BackendNone,
		},
		{
			name: "enterprise default location",
			values: map[string]string{
				auth.EnvUseEnterprise: "true",
				auth.EnvCloudProject:  "proj-1",
			},
			wantConfigured: true,
			wantBackend:    auth.BackendEnterprise,
			wantSource:     auth.EnvCloudProject,
			wantProject:    "proj-1",
			wantLocation:   "global",
		},
		{
			name: "enterprise explicit location",
			values: map[string]string{
				auth.EnvUseEnterprise: "1",
				auth.EnvCloudProject:  "proj-2",
				auth.EnvCloudLocation: "europe-west4",
			},
			wantConfigured: true,
			wantBackend:    auth.BackendEnterprise,
			wantSource:     auth.EnvCloudProject,
			wantProject:    "proj-2",
			wantLocation:   "europe-west4",
		},
		{
			name: "enterprise missing project",
			values: map[string]string{
				auth.EnvUseEnterprise: "true",
			},
			wantConfigured: false,
			wantBackend:    auth.BackendEnterprise,
			wantLocation:   "global",
		},
		{
			name: "gemini api key",
			values: map[string]string{
				auth.EnvGeminiAPIKey: "test-secret-value",
			},
			wantConfigured: true,
			wantBackend:    auth.BackendAPIKey,
			wantSource:     auth.EnvGeminiAPIKey,
		},
		{
			name: "google api key",
			values: map[string]string{
				auth.EnvGoogleAPIKey: "another-dummy-secret",
			},
			wantConfigured: true,
			wantBackend:    auth.BackendAPIKey,
			wantSource:     auth.EnvGoogleAPIKey,
		},
		{
			name: "enterprise false selects api key",
			values: map[string]string{
				auth.EnvUseEnterprise: "false",
				auth.EnvCloudProject:  "old-proj",
				auth.EnvGeminiAPIKey:  "test-secret-value",
			},
			wantConfigured: true,
			wantBackend:    auth.BackendAPIKey,
			wantSource:     auth.EnvGeminiAPIKey,
		},
		{
			name: "project set without enterprise enabled",
			values: map[string]string{
				auth.EnvCloudProject: "proj-only",
			},
			wantConfigured: false,
			wantBackend:    auth.BackendNone,
			wantProject:    "proj-only",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			snap := auth.NewSnapshot(tc.values, nil)
			got := auth.ClassifyGemini(snap)
			if got.Configured != tc.wantConfigured {
				t.Errorf("Configured = %t, want %t", got.Configured, tc.wantConfigured)
			}
			if got.Backend != tc.wantBackend {
				t.Errorf("Backend = %q, want %q", got.Backend, tc.wantBackend)
			}
			if got.Source != tc.wantSource {
				t.Errorf("Source = %q, want %q", got.Source, tc.wantSource)
			}
			if got.Project != tc.wantProject {
				t.Errorf("Project = %q, want %q", got.Project, tc.wantProject)
			}
			if got.Location != tc.wantLocation {
				t.Errorf("Location = %q, want %q", got.Location, tc.wantLocation)
			}
			if got.Detail == "" {
				t.Error("expected non-empty Detail")
			}
			for _, forbidden := range []string{"Layer 1", "0600", "test-secret-value", "another-dummy-secret"} {
				if strings.Contains(got.Detail, forbidden) {
					t.Errorf("Detail contains forbidden text %q: %s", forbidden, got.Detail)
				}
			}
		})
	}
}

func TestConfigureEnterpriseDoesNotProbe(t *testing.T) {
	isolateTestEnv(t)
	probed := false
	store := newTestStore(t, func(o *auth.StoreOptions) {
		o.Provider = newTestProvider(func(context.Context, auth.Snapshot) error {
			probed = true
			return nil
		})
	})

	if _, err := store.ConfigureEnterprise("   ", ""); err == nil {
		t.Fatal("expected error for blank project")
	}

	payload, err := store.ConfigureEnterprise("my-gcp-project", "")
	if err != nil {
		t.Fatalf("ConfigureEnterprise: %v", err)
	}
	if probed {
		t.Fatal("ConfigureEnterprise must save only and never run Probe")
	}
	if !payload.EnvExists || !payload.Auth.Configured || payload.Auth.Backend != auth.BackendEnterprise {
		t.Fatalf("unexpected payload: %+v", payload)
	}
	if payload.Auth.Project != "my-gcp-project" || payload.Auth.Location != "global" {
		t.Fatalf("unexpected project/location: %+v", payload.Auth)
	}
}

func TestRefreshAndProbe(t *testing.T) {
	isolateTestEnv(t)
	t.Run("missing env file fails fast", func(t *testing.T) {
		store := newTestStore(t)
		if _, err := store.RefreshAndProbe(context.Background(), ""); err == nil {
			t.Fatal("expected error when .env does not exist")
		}
	})

	t.Run("backend mismatch fails fast", func(t *testing.T) {
		store := newTestStore(t)
		if _, err := store.ConfigureEnterprise("demo-proj", "global"); err != nil {
			t.Fatalf("ConfigureEnterprise: %v", err)
		}
		if _, err := store.RefreshAndProbe(context.Background(), auth.BackendAPIKey); err == nil {
			t.Fatal("expected mismatch error")
		}
	})

	t.Run("probe timeout enforced", func(t *testing.T) {
		store := newTestStore(t, func(o *auth.StoreOptions) {
			o.ProbeTimeout = 40 * time.Millisecond
			o.Provider = newTestProvider(func(ctx context.Context, _ auth.Snapshot) error {
				<-ctx.Done()
				return ctx.Err()
			})
		})
		if _, err := store.ConfigureEnterprise("demo-proj", "global"); err != nil {
			t.Fatalf("ConfigureEnterprise: %v", err)
		}
		_, err := store.RefreshAndProbe(context.Background(), auth.BackendEnterprise)
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("err = %v, want context.DeadlineExceeded", err)
		}
	})

	t.Run("probe failure returns clean error", func(t *testing.T) {
		probeFailure := errors.New("upstream rejected credentials")
		store := newTestStore(t, func(o *auth.StoreOptions) {
			o.Provider = newTestProvider(func(_ context.Context, _ auth.Snapshot) error {
				return probeFailure
			})
		})
		if err := store.WriteKeys(map[string]string{auth.EnvGeminiAPIKey: "test-secret-value"}, nil); err != nil {
			t.Fatalf("WriteKeys: %v", err)
		}
		_, err := store.RefreshAndProbe(context.Background(), auth.BackendAPIKey)
		if !errors.Is(err, probeFailure) {
			t.Fatalf("err = %v, want wrapped %v", err, probeFailure)
		}
		if strings.Contains(err.Error(), "test-secret-value") {
			t.Fatalf("probe error leaked secret: %s", err.Error())
		}
	})

	t.Run("success invokes reload and probe", func(t *testing.T) {
		var reloads, probes atomic.Int32
		store := newTestStore(t, func(o *auth.StoreOptions) {
			o.OnReload = func(auth.Snapshot) error {
				reloads.Add(1)
				return nil
			}
			o.Provider = newTestProvider(func(context.Context, auth.Snapshot) error {
				probes.Add(1)
				return nil
			})
		})
		if _, err := store.ConfigureEnterprise("demo-proj", "us-central1"); err != nil {
			t.Fatalf("ConfigureEnterprise: %v", err)
		}
		revAfterConfig := store.Snapshot().Revision()
		if reloads.Load() != 1 || revAfterConfig != 2 {
			t.Fatalf("after ConfigureEnterprise: reloads=%d rev=%d, want 1 and 2", reloads.Load(), revAfterConfig)
		}

		// Unchanged .env runs Probe without spuriously re-firing OnReload or bumping revision.
		payload, err := store.RefreshAndProbe(context.Background(), auth.BackendEnterprise)
		if err != nil {
			t.Fatalf("RefreshAndProbe: %v", err)
		}
		if !payload.Auth.Configured || payload.Auth.Location != "us-central1" {
			t.Fatalf("unexpected payload: %+v", payload)
		}
		if probes.Load() != 1 || reloads.Load() != 1 || store.Snapshot().Revision() != revAfterConfig {
			t.Fatalf("unchanged RefreshAndProbe: probes=%d reloads=%d rev=%d", probes.Load(), reloads.Load(), store.Snapshot().Revision())
		}

		// External edit to .env bumps revision, fires OnReload, and probes the updated snapshot.
		updated := "GOOGLE_GENAI_USE_ENTERPRISE=true\nGOOGLE_CLOUD_PROJECT=demo-proj\nGOOGLE_CLOUD_LOCATION=europe-west4\n"
		if err := os.WriteFile(store.EnvPath(), []byte(updated), 0o600); err != nil {
			t.Fatalf("external write .env: %v", err)
		}
		payload, err = store.RefreshAndProbe(context.Background(), auth.BackendEnterprise)
		if err != nil {
			t.Fatalf("RefreshAndProbe after external edit: %v", err)
		}
		if payload.Auth.Location != "europe-west4" {
			t.Fatalf("location = %q, want europe-west4", payload.Auth.Location)
		}
		if probes.Load() != 2 || reloads.Load() != 2 || store.Snapshot().Revision() != revAfterConfig+1 {
			t.Fatalf("changed RefreshAndProbe: probes=%d reloads=%d rev=%d", probes.Load(), reloads.Load(), store.Snapshot().Revision())
		}
	})

	t.Run("reload hook error propagates on external edit", func(t *testing.T) {
		hookErr := errors.New("reload cache reset failed")
		failNext := false
		store := newTestStore(t, func(o *auth.StoreOptions) {
			o.OnReload = func(auth.Snapshot) error {
				if failNext {
					return hookErr
				}
				return nil
			}
		})
		if _, err := store.ConfigureEnterprise("demo-proj", "global"); err != nil {
			t.Fatalf("ConfigureEnterprise: %v", err)
		}
		failNext = true
		updated := "GOOGLE_GENAI_USE_ENTERPRISE=true\nGOOGLE_CLOUD_PROJECT=demo-proj-2\nGOOGLE_CLOUD_LOCATION=global\n"
		if err := os.WriteFile(store.EnvPath(), []byte(updated), 0o600); err != nil {
			t.Fatalf("external write .env: %v", err)
		}
		_, err := store.RefreshAndProbe(context.Background(), auth.BackendEnterprise)
		if !errors.Is(err, hookErr) {
			t.Fatalf("err = %v, want wrapped %v", err, hookErr)
		}
	})
}

func TestRunSetupCLI(t *testing.T) {
	isolateTestEnv(t)
	store := newTestStore(t)

	run := func(args []string) (string, string, error) {
		var stdout, stderr bytes.Buffer
		err := auth.RunSetupCLI(context.Background(), args, auth.SetupCLIConfig{
			PluginName: "demo-plugin",
			Store:      store,
			Stdout:     &stdout,
			Stderr:     &stderr,
		})
		return stdout.String(), stderr.String(), err
	}

	// --path
	out, _, err := run([]string{"--path"})
	if err != nil {
		t.Fatalf("--path: %v", err)
	}
	if strings.TrimSpace(out) != store.EnvPath() {
		t.Fatalf("--path output = %q, want %q", strings.TrimSpace(out), store.EnvPath())
	}

	// --check fails when unconfigured
	if _, _, err := run([]string{"--check"}); err == nil {
		t.Fatal("expected --check to fail when unconfigured")
	}

	// --init creates .env
	if _, _, err := run([]string{"--init"}); err != nil {
		t.Fatalf("--init: %v", err)
	}
	if !store.EnvExists() {
		t.Fatal("expected .env to exist after --init")
	}

	// --enterprise configures enterprise mode with explicit location
	if _, _, err := run([]string{"--enterprise", "cli-proj", "--location", "us-east1"}); err != nil {
		t.Fatalf("--enterprise: %v", err)
	}
	if st := store.Status(); !st.Configured || st.Backend != auth.BackendEnterprise || st.Project != "cli-proj" || st.Location != "us-east1" {
		t.Fatalf("unexpected status after --enterprise: %+v", st)
	}

	// --check succeeds now and prints non-secret status
	out, _, err = run([]string{"--check"})
	if err != nil {
		t.Fatalf("--check after config: %v", err)
	}
	if !strings.Contains(out, "cli-proj") || !strings.Contains(out, "us-east1") {
		t.Fatalf("unexpected --check output:\n%s", out)
	}

	// --enterprise defaults location to global
	if _, _, err := run([]string{"--enterprise", "cli-proj-default"}); err != nil {
		t.Fatalf("--enterprise default location: %v", err)
	}
	if st := store.Status(); !st.Configured || st.Project != "cli-proj-default" || st.Location != "global" {
		t.Fatalf("unexpected status after default location --enterprise: %+v", st)
	}

	// No action flags rejected and usage references "<plugin> setup auth"
	if _, stderrOut, err := run(nil); err == nil {
		t.Fatal("expected error when no action flags are provided")
	} else if !strings.Contains(stderrOut, "Usage of demo-plugin setup auth:") {
		t.Fatalf("usage output = %q, want %q", stderrOut, "Usage of demo-plugin setup auth:")
	}

	// Multiple action flags rejected
	if _, _, err := run([]string{"--path", "--check"}); err == nil {
		t.Fatal("expected error for multiple action flags")
	}

	// Unexpected positional arguments rejected
	if _, _, err := run([]string{"--path", "extra"}); err == nil {
		t.Fatal("expected error for unexpected positional arguments")
	}
}

func TestRegisterAuthTools(t *testing.T) {
	isolateTestEnv(t)
	var probeErr error
	var probeCalls atomic.Int32
	store := newTestStore(t, func(o *auth.StoreOptions) {
		o.Provider = newTestProvider(func(_ context.Context, _ auth.Snapshot) error {
			probeCalls.Add(1)
			return probeErr
		})
	})

	server := mcp.NewServer(&mcp.Implementation{Name: "test-server", Version: "0.1.0"}, nil)
	auth.RegisterAuthTools(server, store)

	ctx := context.Background()
	ct, st := mcp.NewInMemoryTransports()
	serverSession, err := server.Connect(ctx, st, nil)
	if err != nil {
		t.Fatalf("server.Connect: %v", err)
	}
	defer serverSession.Close()

	client := mcp.NewClient(&mcp.Implementation{Name: "test-ui-client", Version: "0.1.0"}, &mcp.ClientOptions{
		Capabilities: &mcp.ClientCapabilities{
			Extensions: map[string]any{
				mcpui.UIExtensionID: map[string]any{},
			},
		},
	})
	clientSession, err := client.Connect(ctx, ct, nil)
	if err != nil {
		t.Fatalf("client.Connect: %v", err)
	}
	defer clientSession.Close()

	// Verify non-UI clients are rejected by app-only auth tools.
	nonUIClientT, nonUIServerT := mcp.NewInMemoryTransports()
	nonUIServerSession, err := server.Connect(ctx, nonUIServerT, nil)
	if err != nil {
		t.Fatalf("non-UI server.Connect: %v", err)
	}
	defer nonUIServerSession.Close()
	nonUIClient := mcp.NewClient(&mcp.Implementation{Name: "plain-client", Version: "0.1.0"}, nil)
	nonUISession, err := nonUIClient.Connect(ctx, nonUIClientT, nil)
	if err != nil {
		t.Fatalf("non-UI client.Connect: %v", err)
	}
	defer nonUISession.Close()
	nonUIRes, err := nonUISession.CallTool(ctx, &mcp.CallToolParams{Name: "app_get_settings", Arguments: map[string]any{}})
	if err != nil {
		t.Fatalf("non-UI app_get_settings: %v", err)
	}
	if !nonUIRes.IsError {
		t.Fatal("expected non-UI client to be rejected from app-only tool")
	}

	// 1. app_get_settings
	res, err := clientSession.CallTool(ctx, &mcp.CallToolParams{Name: "app_get_settings", Arguments: map[string]any{}})
	if err != nil {
		t.Fatalf("app_get_settings: %v", err)
	}
	if res.IsError {
		raw, _ := json.Marshal(res)
		t.Fatalf("app_get_settings returned error result: %s", string(raw))
	}
	payload := decodePayload(t, res)
	if payload.EnvExists || payload.Auth.Configured {
		t.Fatalf("unexpected initial settings: %+v", payload)
	}

	// 2. app_configure_enterprise_auth (save only, no probe)
	res, err = clientSession.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_configure_enterprise_auth",
		Arguments: map[string]any{
			"project":  "tool-proj",
			"location": "asia-northeast1",
		},
	})
	if err != nil {
		t.Fatalf("app_configure_enterprise_auth: %v", err)
	}
	if res.IsError {
		t.Fatalf("app_configure_enterprise_auth returned error result: %+v", res)
	}
	if probeCalls.Load() != 0 {
		t.Fatalf("app_configure_enterprise_auth ran %d probes, want 0", probeCalls.Load())
	}
	payload = decodePayload(t, res)
	if !payload.Auth.Configured || payload.Auth.Project != "tool-proj" || payload.Auth.Location != "asia-northeast1" {
		t.Fatalf("unexpected configured payload: %+v", payload)
	}

	// 3. app_refresh_auth mismatch returns tool error
	res, err = clientSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_refresh_auth",
		Arguments: map[string]any{"expected_backend": string(auth.BackendAPIKey)},
	})
	if err != nil {
		t.Fatalf("app_refresh_auth mismatch call: %v", err)
	}
	if !res.IsError {
		t.Fatal("expected IsError=true on backend mismatch")
	}

	// 4. app_refresh_auth success
	res, err = clientSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_refresh_auth",
		Arguments: map[string]any{"expected_backend": string(auth.BackendEnterprise)},
	})
	if err != nil {
		t.Fatalf("app_refresh_auth: %v", err)
	}
	if res.IsError {
		t.Fatalf("app_refresh_auth returned error result: %+v", res)
	}
	if probeCalls.Load() != 1 {
		t.Fatalf("probeCalls = %d, want 1", probeCalls.Load())
	}

	// 5. app_refresh_auth returns tool error on failing probe without leaking secrets
	if err := store.WriteKeys(map[string]string{
		auth.EnvUseEnterprise: "false",
		auth.EnvGeminiAPIKey:  "test-secret-value",
	}, nil); err != nil {
		t.Fatalf("WriteKeys: %v", err)
	}
	probeErr = errors.New("upstream rejected credentials")
	res, err = clientSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_refresh_auth",
		Arguments: map[string]any{"expected_backend": string(auth.BackendAPIKey)},
	})
	if err != nil {
		t.Fatalf("app_refresh_auth failing probe: %v", err)
	}
	if !res.IsError {
		t.Fatal("expected IsError=true on failing probe")
	}
	rawRes, _ := json.Marshal(res)
	if strings.Contains(string(rawRes), "test-secret-value") {
		t.Fatalf("tool error leaked secret: %s", string(rawRes))
	}
}

func decodePayload(t *testing.T, res *mcp.CallToolResult) auth.SettingsPayload {
	t.Helper()
	b, err := json.Marshal(res.StructuredContent)
	if err != nil {
		t.Fatalf("marshal StructuredContent: %v", err)
	}
	var payload auth.SettingsPayload
	if err := json.Unmarshal(b, &payload); err != nil {
		t.Fatalf("unmarshal SettingsPayload: %v (raw=%s)", err, string(b))
	}
	return payload
}

func TestStoreConcurrency(t *testing.T) {
	isolateTestEnv(t)
	store := newTestStore(t)
	if err := store.WriteKeys(map[string]string{
		auth.EnvUseEnterprise: "true",
		auth.EnvCloudProject:  "proj-alpha",
		auth.EnvCloudLocation: "us-central1",
	}, nil); err != nil {
		t.Fatalf("initial WriteKeys: %v", err)
	}

	isConsistent := func(st auth.Status) bool {
		if !st.Configured || st.Backend != auth.BackendEnterprise {
			return false
		}
		return (st.Project == "proj-alpha" && st.Location == "us-central1") ||
			(st.Project == "proj-beta" && st.Location == "europe-west4")
	}

	errCh := make(chan error, 64)
	var wg sync.WaitGroup
	for i := range 9 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := range 20 {
				switch id % 3 {
				case 0:
					var updates map[string]string
					if j%2 == 0 {
						updates = map[string]string{
							auth.EnvUseEnterprise: "true",
							auth.EnvCloudProject:  "proj-alpha",
							auth.EnvCloudLocation: "us-central1",
						}
					} else {
						updates = map[string]string{
							auth.EnvUseEnterprise: "true",
							auth.EnvCloudProject:  "proj-beta",
							auth.EnvCloudLocation: "europe-west4",
						}
					}
					if err := store.WriteKeys(updates, nil); err != nil {
						select {
						case errCh <- err:
						default:
						}
						return
					}
				case 1:
					snap, err := store.Reload()
					if err != nil {
						select {
						case errCh <- err:
						default:
						}
						return
					}
					if st := snap.Status(); !isConsistent(st) {
						select {
						case errCh <- errors.New("inconsistent reload status: " + st.Detail):
						default:
						}
						return
					}
				case 2:
					payload := store.Settings()
					if !payload.EnvExists || !isConsistent(payload.Auth) {
						select {
						case errCh <- errors.New("inconsistent Settings() payload: " + payload.Auth.Detail):
						default:
						}
						return
					}
				}
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrency error: %v", err)
	}

	// Verify disk and in-memory snapshot agree after all concurrent writes settle.
	finalSettings := store.Settings()
	finalSnap, err := store.Reload()
	if err != nil {
		t.Fatalf("final Reload: %v", err)
	}
	if !finalSettings.EnvExists || finalSettings.Auth != finalSnap.Status() {
		t.Fatalf("disk/snapshot mismatch: settings=%+v reload=%+v", finalSettings.Auth, finalSnap.Status())
	}
}

func TestRefreshAndProbeDoesNotBlockSettings(t *testing.T) {
	isolateTestEnv(t)
	probeStarted := make(chan struct{})
	releaseProbe := make(chan struct{})

	store := newTestStore(t, func(o *auth.StoreOptions) {
		o.Provider = newTestProvider(func(ctx context.Context, _ auth.Snapshot) error {
			close(probeStarted)
			select {
			case <-releaseProbe:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		})
	})

	if _, err := store.ConfigureEnterprise("probe-proj", "global"); err != nil {
		t.Fatalf("ConfigureEnterprise: %v", err)
	}

	probeDone := make(chan error, 1)
	go func() {
		_, err := store.RefreshAndProbe(context.Background(), auth.BackendEnterprise)
		probeDone <- err
	}()

	<-probeStarted

	settingsDone := make(chan auth.SettingsPayload, 1)
	go func() {
		settingsDone <- store.Settings()
	}()

	select {
	case payload := <-settingsDone:
		if !payload.EnvExists || !payload.Auth.Configured || payload.Auth.Project != "probe-proj" {
			t.Fatalf("unexpected Settings payload while probing: %+v", payload)
		}
	case <-time.After(time.Second):
		close(releaseProbe)
		t.Fatal("Settings() blocked while RefreshAndProbe was running network Probe")
	}

	close(releaseProbe)
	if err := <-probeDone; err != nil {
		t.Fatalf("RefreshAndProbe: %v", err)
	}
}

func TestNULByteValidationFailsFast(t *testing.T) {
	isolateTestEnv(t)
	t.Run("NewStore rejects NUL in managed key and EnvTemplate", func(t *testing.T) {
		prov := newTestProvider(nil)
		if _, err := auth.NewStore(auth.StoreOptions{
			DataDir:     filepath.Join(t.TempDir(), "nul-key"),
			ManagedKeys: []string{"BAD\x00KEY"},
			Provider:    prov,
		}); err == nil {
			t.Fatal("expected NewStore to reject NUL byte in managed key")
		}
		if _, err := auth.NewStore(auth.StoreOptions{
			DataDir:     filepath.Join(t.TempDir(), "nul-tmpl"),
			Provider:    prov,
			EnvTemplate: "# header\x00\n",
		}); err == nil {
			t.Fatal("expected NewStore to reject NUL byte in EnvTemplate")
		}
	})

	t.Run("WriteKeys and ConfigureEnterprise reject NUL in keys and values", func(t *testing.T) {
		store := newTestStore(t)
		if err := store.WriteKeys(map[string]string{auth.EnvGeminiAPIKey: "abc\x00def"}, nil); err == nil {
			t.Fatal("expected WriteKeys to reject NUL byte in value")
		}
		if err := store.WriteKeys(map[string]string{"GEMINI\x00_API_KEY": "abc"}, nil); err == nil {
			t.Fatal("expected WriteKeys to reject NUL byte in key")
		}
		if _, err := store.ConfigureEnterprise("proj\x00id", "global"); err == nil {
			t.Fatal("expected ConfigureEnterprise to reject NUL byte in project")
		}
		if _, err := store.ConfigureEnterprise("proj-id", "us-\x00central1"); err == nil {
			t.Fatal("expected ConfigureEnterprise to reject NUL byte in location")
		}
	})

	t.Run("parser rejects NUL in key or value on disk", func(t *testing.T) {
		cases := []struct {
			name    string
			content string
		}{
			{name: "nul in key", content: "GEMINI\x00_API_KEY=test-secret-value\n"},
			{name: "nul in unmanaged key", content: "BAD\x00KEY=value\n"},
			{name: "nul in unquoted value", content: "GEMINI_API_KEY=abc\x00def\n"},
			{name: "nul in quoted value", content: "GEMINI_API_KEY=\"abc\x00def\"\n"},
			{name: "nul in comment line", content: "# bad\x00comment\nGEMINI_API_KEY=test-secret-value\n"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				store := newTestStore(t)
				if err := os.MkdirAll(filepath.Dir(store.EnvPath()), 0o700); err != nil {
					t.Fatalf("mkdir: %v", err)
				}
				if err := os.WriteFile(store.EnvPath(), []byte(tc.content), 0o600); err != nil {
					t.Fatalf("write .env: %v", err)
				}
				if _, err := store.Reload(); err == nil {
					t.Fatalf("expected Reload to reject %s", tc.name)
				}
				if _, err := store.RefreshAndProbe(context.Background(), ""); err == nil {
					t.Fatalf("expected RefreshAndProbe to reject %s", tc.name)
				}
				if err := store.InitEnvFile(); err == nil {
					t.Fatalf("expected InitEnvFile on corrupt .env to reject %s", tc.name)
				}
				if _, err := auth.NewStore(auth.StoreOptions{
					DataDir:  filepath.Dir(store.EnvPath()),
					Provider: newTestProvider(nil),
				}); err == nil {
					t.Fatalf("expected NewStore initial load to reject %s", tc.name)
				}
			})
		}
	})
}

func TestSnapshotRevisionAndCacheConsistency(t *testing.T) {
	isolateTestEnv(t)
	var (
		reloadCount atomic.Int32
		lastRev     atomic.Uint64
		storeRef    *auth.Store
	)

	store := newTestStore(t, func(o *auth.StoreOptions) {
		o.OnReload = func(snap auth.Snapshot) error {
			reloadCount.Add(1)
			lastRev.Store(snap.Revision())
			// Calling Store methods from inside OnReload must not deadlock or recurse.
			if storeRef != nil {
				if got := storeRef.Snapshot().Revision(); got != snap.Revision() {
					return errors.New("snapshot revision mismatch inside OnReload")
				}
				_ = storeRef.Settings()
			}
			return nil
		}
	})
	storeRef = store

	// Initial load starts at revision 1 without invoking OnReload.
	if rev := store.Snapshot().Revision(); rev != 1 {
		t.Fatalf("initial Revision() = %d, want 1", rev)
	}
	if reloadCount.Load() != 0 {
		t.Fatalf("initial OnReload count = %d, want 0", reloadCount.Load())
	}

	// Repeated unchanged Settings() and Reload() keep Revision() stable and do not fire OnReload.
	_ = store.Settings()
	_ = store.Settings()
	if _, err := store.Reload(); err != nil {
		t.Fatalf("unchanged Reload: %v", err)
	}
	if rev := store.Snapshot().Revision(); rev != 1 {
		t.Fatalf("unchanged Revision() = %d, want 1", rev)
	}
	if reloadCount.Load() != 0 {
		t.Fatalf("unchanged OnReload count = %d, want 0", reloadCount.Load())
	}

	// InitEnvFile() creating .env increments Revision() and triggers OnReload.
	if err := store.InitEnvFile(); err != nil {
		t.Fatalf("InitEnvFile: %v", err)
	}
	if rev := store.Snapshot().Revision(); rev != 2 {
		t.Fatalf("Revision() after InitEnvFile = %d, want 2", rev)
	}
	if reloadCount.Load() != 1 || lastRev.Load() != 2 {
		t.Fatalf("after InitEnvFile: reloads=%d lastRev=%d, want 1 and 2", reloadCount.Load(), lastRev.Load())
	}

	// Second InitEnvFile() when .env is unchanged keeps Revision() stable and does not re-fire OnReload.
	if err := store.InitEnvFile(); err != nil {
		t.Fatalf("second InitEnvFile: %v", err)
	}
	if rev := store.Snapshot().Revision(); rev != 2 || reloadCount.Load() != 1 {
		t.Fatalf("second unchanged InitEnvFile: rev=%d reloads=%d, want 2 and 1", rev, reloadCount.Load())
	}

	// External edit to .env observed via Settings() increments Revision() and triggers OnReload.
	externalEnv := "GEMINI_API_KEY=external-dummy-key\n"
	if err := os.WriteFile(store.EnvPath(), []byte(externalEnv), 0o600); err != nil {
		t.Fatalf("write external .env: %v", err)
	}
	payload := store.Settings()
	if !payload.EnvExists || !payload.Auth.Configured || payload.Auth.Backend != auth.BackendAPIKey {
		t.Fatalf("unexpected payload after external edit: %+v", payload)
	}
	if rev := store.Snapshot().Revision(); rev != 3 {
		t.Fatalf("Revision() after external edit via Settings() = %d, want 3", rev)
	}
	if reloadCount.Load() != 2 || lastRev.Load() != 3 {
		t.Fatalf("after Settings() external edit: reloads=%d lastRev=%d, want 2 and 3", reloadCount.Load(), lastRev.Load())
	}

	// Repeated Settings() and Reload() with unchanged .env do not bump Revision() or re-fire OnReload.
	_ = store.Settings()
	_ = store.Settings()
	snap, err := store.Reload()
	if err != nil {
		t.Fatalf("Reload after Settings(): %v", err)
	}
	if snap.Revision() != 3 || reloadCount.Load() != 2 {
		t.Fatalf("after unchanged Settings()/Reload(): rev=%d reloads=%d, want 3 and 2", snap.Revision(), reloadCount.Load())
	}

	// InitEnvFile() propagates OnReload errors when .env is created.
	hookErr := errors.New("init reload failed")
	errStore := newTestStore(t, func(o *auth.StoreOptions) {
		o.OnReload = func(auth.Snapshot) error { return hookErr }
	})
	if err := errStore.InitEnvFile(); !errors.Is(err, hookErr) {
		t.Fatalf("InitEnvFile err = %v, want wrapped %v", err, hookErr)
	}
}

func TestStoreCustomEnvTemplate(t *testing.T) {
	isolateTestEnv(t)
	const customTemplate = "# Custom plugin .env template\n# Uncomment one option below:\n# GEMINI_API_KEY=\n"
	store := newTestStore(t, func(o *auth.StoreOptions) {
		o.EnvTemplate = customTemplate
	})

	if err := store.InitEnvFile(); err != nil {
		t.Fatalf("InitEnvFile: %v", err)
	}
	data, err := os.ReadFile(store.EnvPath())
	if err != nil {
		t.Fatalf("read .env: %v", err)
	}
	if string(data) != customTemplate {
		t.Fatalf(".env content = %q, want %q", string(data), customTemplate)
	}

	// Existing file is never overwritten by subsequent InitEnvFile calls.
	const existing = "# Custom plugin .env template\nGEMINI_API_KEY=keep-existing-key\n"
	if err := os.WriteFile(store.EnvPath(), []byte(existing), 0o600); err != nil {
		t.Fatalf("write existing .env: %v", err)
	}
	if err := store.InitEnvFile(); err != nil {
		t.Fatalf("second InitEnvFile: %v", err)
	}
	data, err = os.ReadFile(store.EnvPath())
	if err != nil {
		t.Fatalf("read .env after second init: %v", err)
	}
	if string(data) != existing {
		t.Fatalf(".env overwritten: got %q, want %q", string(data), existing)
	}
}

func TestEnvFileParsingAndCLIHardening(t *testing.T) {
	isolateTestEnv(t)

	t.Run("dotenv quoting, escapes, deduplication, and invalid keys", func(t *testing.T) {
		store := newTestStore(t, func(o *auth.StoreOptions) {
			o.ManagedKeys = []string{
				"GEMINI_API_KEY",
				"GOOGLE_API_KEY",
				"GOOGLE_CLOUD_PROJECT",
				"GOOGLE_CLOUD_LOCATION",
				"GOOGLE_GENAI_USE_VERTEXAI",
				"GOOGLE_GENAI_USE_ENTERPRISE",
				"az_09",
			}
		})

		// Write raw .env exercising single quotes, double-quoted escapes, export\t,
		// empty-quote clearing, invalid key lines (=val, 1BAD=val), and no trailing newline.
		rawEnv := strings.Join([]string{
			"# comment",
			"=missing-key",
			"1INVALID=ignored",
			"export\tGOOGLE_API_KEY='single quoted # value'",
			`GEMINI_API_KEY="escaped \"quote\" \\slash \n\r\t \x"`,
			`GOOGLE_CLOUD_PROJECT=initial`,
			`GOOGLE_CLOUD_PROJECT=""`,
			"GEMINI_API_KEY=dup-second",
			"az_09=ok-boundary",
		}, "\n") // intentionally no trailing newline
		if err := os.MkdirAll(filepath.Dir(store.EnvPath()), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(store.EnvPath(), []byte(rawEnv), 0o600); err != nil {
			t.Fatal(err)
		}

		snap, err := store.Reload()
		if err != nil {
			t.Fatalf("Reload() error: %v", err)
		}
		if got := snap.Get("GOOGLE_API_KEY"); got != "single quoted # value" {
			t.Fatalf("GOOGLE_API_KEY = %q, want single-quoted value", got)
		}
		if got := snap.Get("GEMINI_API_KEY"); got != "dup-second" {
			t.Fatalf("GEMINI_API_KEY = %q, want last duplicate value", got)
		}
		if got := snap.Get("GOOGLE_CLOUD_PROJECT"); got != "" {
			t.Fatalf("GOOGLE_CLOUD_PROJECT = %q, want cleared by empty quotes", got)
		}
		if got := snap.Get("az_09"); got != "ok-boundary" {
			t.Fatalf("az_09 = %q, want ok-boundary", got)
		}

		// Verify double-quoted escapes directly on single-line reload.
		if err := os.WriteFile(store.EnvPath(), []byte(`GEMINI_API_KEY="a\"b\\c\nd\re\tf\q"`+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		snap, err = store.Reload()
		if err != nil {
			t.Fatalf("Reload(escapes) error: %v", err)
		}
		wantEscaped := "a\"b\\c\nd\re\tf\\q"
		if got := snap.Get("GEMINI_API_KEY"); got != wantEscaped {
			t.Fatalf("unescaped GEMINI_API_KEY = %q, want %q", got, wantEscaped)
		}

		// WriteKeys deduplicates duplicate managed keys and round-trips values requiring quotes.
		if err := os.WriteFile(store.EnvPath(), []byte("GEMINI_API_KEY=old1\nGEMINI_API_KEY=old2"), 0o600); err != nil {
			t.Fatal(err)
		}
		special := `val with "quotes", \slash, #hash, $var, =eq`
		if err := store.WriteKeys(map[string]string{"GEMINI_API_KEY": special}, nil); err != nil {
			t.Fatalf("WriteKeys(special) error: %v", err)
		}
		disk, err := os.ReadFile(store.EnvPath())
		if err != nil {
			t.Fatal(err)
		}
		if count := strings.Count(string(disk), "GEMINI_API_KEY="); count != 1 {
			t.Fatalf("expected deduplicated GEMINI_API_KEY line, got %d in:\n%s", count, string(disk))
		}
		snap, err = store.Reload()
		if err != nil {
			t.Fatalf("Reload(round-trip) error: %v", err)
		}
		if got := snap.Get("GEMINI_API_KEY"); got != special {
			t.Fatalf("round-tripped value = %q, want %q", got, special)
		}

		// Leading-digit managed key is rejected by NewStore.
		if _, err := auth.NewStore(auth.StoreOptions{
			DataDir:     filepath.Join(t.TempDir(), "bad-key"),
			ManagedKeys: []string{"0BAD_KEY"},
			Provider:    newTestProvider(nil),
		}); err == nil {
			t.Fatal("expected NewStore to reject key starting with digit")
		}
	})

	t.Run("RunSetupCLI mutual exclusion and check output", func(t *testing.T) {
		store := newTestStore(t)

		// Multiple action flags must fail fast.
		for _, badArgs := range [][]string{
			{"--path", "--check"},
			{"--init", "--enterprise", "demo-proj"},
			{"--path", "--init"},
			{"--check", "--enterprise", "demo-proj"},
		} {
			var out, errBuf bytes.Buffer
			err := auth.RunSetupCLI(context.Background(), badArgs, auth.SetupCLIConfig{
				PluginName: "demo",
				Store:      store,
				Stdout:     &out,
				Stderr:     &errBuf,
			})
			if err == nil {
				t.Errorf("RunSetupCLI(%v) = nil, want conflict error", badArgs)
			}
		}

		// --check on unconfigured store returns error.
		var out, errBuf bytes.Buffer
		if err := auth.RunSetupCLI(context.Background(), []string{"--check"}, auth.SetupCLIConfig{
			PluginName: "demo",
			Store:      store,
			Stdout:     &out,
			Stderr:     &errBuf,
		}); err == nil {
			t.Fatal("RunSetupCLI(--check unconfigured) = nil, want error")
		}

		// Configure Enterprise -> --check prints Project and Location and succeeds.
		out.Reset()
		errBuf.Reset()
		if err := auth.RunSetupCLI(context.Background(), []string{"--enterprise", "my-proj", "--location", "us-central1"}, auth.SetupCLIConfig{
			PluginName: "demo",
			Store:      store,
			Stdout:     &out,
			Stderr:     &errBuf,
		}); err != nil {
			t.Fatalf("RunSetupCLI(--enterprise) error: %v", err)
		}
		out.Reset()
		if err := auth.RunSetupCLI(context.Background(), []string{"--check"}, auth.SetupCLIConfig{
			PluginName: "demo",
			Store:      store,
			Stdout:     &out,
			Stderr:     &errBuf,
		}); err != nil {
			t.Fatalf("RunSetupCLI(--check enterprise) error: %v", err)
		}
		if !strings.Contains(out.String(), "Project:    my-proj") || !strings.Contains(out.String(), "Location:   us-central1") {
			t.Fatalf("unexpected enterprise --check output:\n%s", out.String())
		}

		// API key mode -> --check omits Project/Location and never prints secret.
		const secret = "super-secret-check-key"
		if err := os.WriteFile(store.EnvPath(), []byte("GEMINI_API_KEY="+secret+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		out.Reset()
		if err := auth.RunSetupCLI(context.Background(), []string{"--check"}, auth.SetupCLIConfig{
			PluginName: "demo",
			Store:      store,
			Stdout:     &out,
			Stderr:     &errBuf,
		}); err != nil {
			t.Fatalf("RunSetupCLI(--check api key) error: %v", err)
		}
		if strings.Contains(out.String(), secret) || strings.Contains(out.String(), "Project:") || strings.Contains(out.String(), "Location:") {
			t.Fatalf("unexpected API key --check output:\n%s", out.String())
		}
	})
}
