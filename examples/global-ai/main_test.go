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

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danicat/mcp-app-kit/auth"
	"github.com/danicat/mcp-app-kit/jobs"
	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func connectClients(t *testing.T, server *mcp.Server) (uiSession *mcp.ClientSession, cliSession *mcp.ClientSession) {
	t.Helper()
	ctx := context.Background()

	uiClientT, uiServerT := mcp.NewInMemoryTransports()
	uiServerSession, err := server.Connect(ctx, uiServerT, nil)
	if err != nil {
		t.Fatalf("connect UI server session: %v", err)
	}
	t.Cleanup(func() { _ = uiServerSession.Close() })

	uiClient := mcp.NewClient(&mcp.Implementation{Name: "test-ui-host", Version: "0.1.0"}, &mcp.ClientOptions{
		Capabilities: &mcp.ClientCapabilities{
			Extensions: map[string]any{
				mcpui.UIExtensionID: map[string]any{},
			},
		},
	})
	uiSession, err = uiClient.Connect(ctx, uiClientT, nil)
	if err != nil {
		t.Fatalf("connect UI client session: %v", err)
	}
	t.Cleanup(func() { _ = uiSession.Close() })

	cliClientT, cliServerT := mcp.NewInMemoryTransports()
	cliServerSession, err := server.Connect(ctx, cliServerT, nil)
	if err != nil {
		t.Fatalf("connect CLI server session: %v", err)
	}
	t.Cleanup(func() { _ = cliServerSession.Close() })

	cliClient := mcp.NewClient(&mcp.Implementation{Name: "test-cli-client", Version: "0.1.0"}, nil)
	cliSession, err = cliClient.Connect(ctx, cliClientT, nil)
	if err != nil {
		t.Fatalf("connect CLI client session: %v", err)
	}
	t.Cleanup(func() { _ = cliSession.Close() })

	return uiSession, cliSession
}

func decodeStructured[T any](t *testing.T, res *mcp.CallToolResult) T {
	t.Helper()
	raw, err := json.Marshal(res.StructuredContent)
	if err != nil {
		t.Fatalf("marshal StructuredContent: %v", err)
	}
	var out T
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal StructuredContent into %T: %v (raw=%s)", out, err, string(raw))
	}
	return out
}

func TestEmptyLaunchAndEnterpriseAuthFlow(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	dataDir := filepath.Join(t.TempDir(), "plugin-data")

	var probeCalls atomic.Int32
	provider := auth.StaticProvider{
		Classifier: auth.ClassifyGemini,
		Prober: func(_ context.Context, snap auth.Snapshot) error {
			probeCalls.Add(1)
			if !auth.ClassifyGemini(snap).Configured {
				return os.ErrInvalid
			}
			return nil
		},
	}

	store, err := newStore(dataDir, "", provider)
	if err != nil {
		t.Fatalf("newStore: %v", err)
	}

	serverCtx, cancelServer := context.WithCancel(context.Background())
	defer cancelServer()
	jobMgr := jobs.NewManager(jobs.Options{})
	defer jobMgr.Close()

	server, err := newServer(serverCtx, store, jobMgr)
	if err != nil {
		t.Fatalf("newServer: %v", err)
	}

	uiSession, _ := connectClients(t, server)
	ctx := context.Background()

	// 1. Empty {} launch returns unconfigured auth status (first-launch gate trigger).
	launchRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_global_ai",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("open_global_ai: %v", err)
	}
	if launchRes.IsError {
		t.Fatalf("open_global_ai returned IsError: %+v", launchRes)
	}
	launchOut := decodeStructured[openGlobalAIOutput](t, launchRes)
	if launchOut.Settings.Auth.Configured {
		t.Fatalf("expected unconfigured auth on empty launch, got %+v", launchOut.Settings.Auth)
	}
	if launchOut.Settings.Auth.Backend != auth.BackendNone {
		t.Fatalf("backend = %q, want %q", launchOut.Settings.Auth.Backend, auth.BackendNone)
	}
	if launchOut.Settings.EnvExists {
		t.Fatalf("expected EnvExists=false on clean dataDir")
	}
	if launchOut.Settings.EnvPath != filepath.Join(dataDir, ".env") {
		t.Fatalf("EnvPath = %q, want %q", launchOut.Settings.EnvPath, filepath.Join(dataDir, ".env"))
	}

	// Verify embedded ui:// HTML resource is readable.
	readRes, err := uiSession.ReadResource(ctx, &mcp.ReadResourceParams{URI: appResourceURI})
	if err != nil {
		t.Fatalf("ReadResource(%q): %v", appResourceURI, err)
	}
	if len(readRes.Contents) != 1 || readRes.Contents[0].MIMEType != mcpui.AppResourceMIME {
		t.Fatalf("unexpected UI resource contents: %+v", readRes.Contents)
	}

	// 2. app_configure_enterprise_auth saves ${PLUGIN_DATA}/.env (0600) without probing.
	saveRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_configure_enterprise_auth",
		Arguments: map[string]any{
			"project":  "demo-enterprise-proj",
			"location": "global",
		},
	})
	if err != nil {
		t.Fatalf("app_configure_enterprise_auth: %v", err)
	}
	if saveRes.IsError {
		t.Fatalf("app_configure_enterprise_auth returned error: %+v", saveRes)
	}
	if got := probeCalls.Load(); got != 0 {
		t.Fatalf("app_configure_enterprise_auth called Probe %d times, want 0", got)
	}
	saveOut := decodeStructured[auth.SettingsPayload](t, saveRes)
	if !saveOut.EnvExists || !saveOut.Auth.Configured || saveOut.Auth.Backend != auth.BackendEnterprise {
		t.Fatalf("unexpected saved enterprise payload: %+v", saveOut)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(saveOut.EnvPath)
		if err != nil {
			t.Fatalf("stat .env: %v", err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf(".env permissions = %o, want 0600", perm)
		}
	}

	// 3. app_refresh_auth rejects mismatching expected_backend.
	mismatchRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_refresh_auth",
		Arguments: map[string]any{"expected_backend": string(auth.BackendAPIKey)},
	})
	if err != nil {
		t.Fatalf("app_refresh_auth mismatch: %v", err)
	}
	if !mismatchRes.IsError {
		t.Fatal("expected IsError=true for mismatching expected_backend")
	}
	if got := probeCalls.Load(); got != 0 {
		t.Fatalf("mismatched backend should not probe, got %d calls", got)
	}

	// 4. app_refresh_auth succeeds with matching expected_backend and invokes probe once.
	matchRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_refresh_auth",
		Arguments: map[string]any{"expected_backend": string(auth.BackendEnterprise)},
	})
	if err != nil {
		t.Fatalf("app_refresh_auth matching: %v", err)
	}
	if matchRes.IsError {
		t.Fatalf("app_refresh_auth matching returned error: %+v", matchRes)
	}
	if got := probeCalls.Load(); got != 1 {
		t.Fatalf("probe calls = %d, want 1", got)
	}
	matchOut := decodeStructured[auth.SettingsPayload](t, matchRes)
	if matchOut.Auth.Project != "demo-enterprise-proj" || matchOut.Auth.Location != "global" {
		t.Fatalf("unexpected verified payload: %+v", matchOut)
	}
}

func TestSetupAuthCLISubcommand(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	dataDir := filepath.Join(t.TempDir(), "cli-data")
	envPath := filepath.Join(dataDir, ".env")

	runCLI := func(args []string) (string, string, error) {
		var stdout, stderr bytes.Buffer
		err := run(context.Background(), append([]string{"--data-dir", dataDir, "setup", "auth"}, args...), runConfig{
			Stdout: &stdout,
			Stderr: &stderr,
		})
		return stdout.String(), stderr.String(), err
	}

	// --path
	out, _, err := runCLI([]string{"--path"})
	if err != nil {
		t.Fatalf("setup auth --path: %v", err)
	}
	if strings.TrimSpace(out) != envPath {
		t.Fatalf("--path output = %q, want %q", strings.TrimSpace(out), envPath)
	}

	// --init
	out, _, err = runCLI([]string{"--init"})
	if err != nil {
		t.Fatalf("setup auth --init: %v", err)
	}
	if !strings.Contains(out, envPath) {
		t.Fatalf("--init output = %q, want path %q", out, envPath)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(envPath)
		if err != nil {
			t.Fatalf("stat initialized .env: %v", err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("initialized .env mode = %o, want 0600", perm)
		}
	}

	// --check fails before credentials are configured
	if _, _, err := runCLI([]string{"--check"}); err == nil {
		t.Fatal("expected --check to fail before credentials are configured")
	}

	// --enterprise
	out, _, err = runCLI([]string{"--enterprise", "cli-proj", "--location", "us-central1"})
	if err != nil {
		t.Fatalf("setup auth --enterprise: %v", err)
	}
	if !strings.Contains(out, "cli-proj") {
		t.Fatalf("--enterprise output = %q, want project id", out)
	}

	// --check passes for enterprise
	out, _, err = runCLI([]string{"--check"})
	if err != nil {
		t.Fatalf("setup auth --check (enterprise): %v", err)
	}
	if !strings.Contains(out, string(auth.BackendEnterprise)) || !strings.Contains(out, "Configured: true") {
		t.Fatalf("--check output unexpected:\n%s", out)
	}

	// Writing a local API key directly to .env configures gemini_api without printing the value.
	const dummyKey = "local-test-credential-value"
	envBody := "GOOGLE_GENAI_USE_ENTERPRISE=false\nGEMINI_API_KEY=" + dummyKey + "\n"
	if err := os.WriteFile(envPath, []byte(envBody), 0o600); err != nil {
		t.Fatalf("write .env: %v", err)
	}

	out, errOut, err := runCLI([]string{"--check"})
	if err != nil {
		t.Fatalf("setup auth --check (api key): %v", err)
	}
	if !strings.Contains(out, string(auth.BackendAPIKey)) || !strings.Contains(out, "Configured: true") {
		t.Fatalf("--check output for api key unexpected:\n%s", out)
	}
	if strings.Contains(out, dummyKey) || strings.Contains(errOut, dummyKey) {
		t.Fatalf("--check leaked credential to output: stdout=%q stderr=%q", out, errOut)
	}
}

func TestBackgroundJobLifecycleAndUIGating(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	dataDir := filepath.Join(t.TempDir(), "jobs-data")

	store, err := newStore(dataDir, "", nil)
	if err != nil {
		t.Fatalf("newStore: %v", err)
	}

	serverCtx, cancelServer := context.WithCancel(context.Background())
	defer cancelServer()
	jobMgr := jobs.NewManager(jobs.Options{})
	defer jobMgr.Close()

	server, err := newServer(serverCtx, store, jobMgr)
	if err != nil {
		t.Fatalf("newServer: %v", err)
	}

	uiSession, cliSession := connectClients(t, server)
	ctx := context.Background()

	// 1. Non-UI CLI client must be rejected from all UI-gated app tools.
	for _, toolCall := range []*mcp.CallToolParams{
		{Name: "app_get_settings", Arguments: map[string]any{}},
		{Name: "app_start_job", Arguments: map[string]any{"task": "blocked-task"}},
		{Name: "app_list_jobs", Arguments: map[string]any{}},
		{Name: "app_job_status", Arguments: map[string]any{"id": "job-1"}},
		{Name: "app_cancel_job", Arguments: map[string]any{"id": "job-1"}},
	} {
		res, err := cliSession.CallTool(ctx, toolCall)
		if err != nil {
			t.Fatalf("non-UI call %s returned protocol error: %v", toolCall.Name, err)
		}
		if !res.IsError {
			t.Fatalf("expected non-UI client to be rejected from %s", toolCall.Name)
		}
	}

	// 2. UI client starts a cancellable background job.
	startRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_start_job",
		Arguments: map[string]any{
			"task":          "Index notes",
			"steps":         30,
			"step_delay_ms": 40,
		},
	})
	if err != nil {
		t.Fatalf("app_start_job: %v", err)
	}
	if startRes.IsError {
		t.Fatalf("app_start_job returned IsError: %+v", startRes)
	}
	started := decodeStructured[jobs.Snapshot](t, startRes)
	if started.ID == "" || started.State != jobs.StateRunning {
		t.Fatalf("unexpected started job snapshot: %+v", started)
	}

	// 3. Poll app_job_status until full progress logs appear for the active job.
	var statusSnap jobs.Snapshot
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		res, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
			Name:      "app_job_status",
			Arguments: map[string]any{"id": started.ID},
		})
		if err != nil {
			t.Fatalf("app_job_status: %v", err)
		}
		if res.IsError {
			t.Fatalf("app_job_status returned error: %+v", res)
		}
		statusSnap = decodeStructured[jobs.Snapshot](t, res)
		if len(statusSnap.Logs) > 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if len(statusSnap.Logs) == 0 {
		t.Fatalf("expected live logs from app_job_status for job %s, got %+v", started.ID, statusSnap)
	}

	// 4. app_list_jobs returns log-free summaries (Logs must be nil/empty).
	listRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_list_jobs",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("app_list_jobs: %v", err)
	}
	if listRes.IsError {
		t.Fatalf("app_list_jobs returned error: %+v", listRes)
	}
	listOut := decodeStructured[listJobsOutput](t, listRes)
	if len(listOut.Jobs) != 1 || listOut.Jobs[0].ID != started.ID {
		t.Fatalf("unexpected app_list_jobs result: %+v", listOut.Jobs)
	}
	if len(listOut.Jobs[0].Logs) != 0 {
		t.Fatalf("expected app_list_jobs to return log-free summaries, got %d log entries", len(listOut.Jobs[0].Logs))
	}

	// 5. Cancel the running job via app_cancel_job.
	cancelRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name:      "app_cancel_job",
		Arguments: map[string]any{"id": started.ID},
	})
	if err != nil {
		t.Fatalf("app_cancel_job: %v", err)
	}
	if cancelRes.IsError {
		t.Fatalf("app_cancel_job returned error: %+v", cancelRes)
	}

	// 6. Poll until job reaches StateCancelled.
	deadline = time.Now().Add(3 * time.Second)
	var finalJob jobs.Snapshot
	for time.Now().Before(deadline) {
		res, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
			Name:      "app_job_status",
			Arguments: map[string]any{"id": started.ID},
		})
		if err != nil {
			t.Fatalf("app_job_status after cancel: %v", err)
		}
		snap := decodeStructured[jobs.Snapshot](t, res)
		if snap.State == jobs.StateCancelled {
			finalJob = snap
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if finalJob.State != jobs.StateCancelled {
		t.Fatalf("expected job %s to transition to cancelled, got %+v", started.ID, finalJob)
	}
}

func TestBackgroundJobConcurrencyLimit(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	dataDir := filepath.Join(t.TempDir(), "concurrency-data")

	store, err := newStore(dataDir, "", nil)
	if err != nil {
		t.Fatalf("newStore: %v", err)
	}

	serverCtx, cancelServer := context.WithCancel(context.Background())
	defer cancelServer()
	jobMgr := jobs.NewManager(jobs.Options{})
	defer jobMgr.Close()

	server, err := newServer(serverCtx, store, jobMgr)
	if err != nil {
		t.Fatalf("newServer: %v", err)
	}

	uiSession, _ := connectClients(t, server)
	ctx := context.Background()

	// Fill up to jobs.DefaultMaxConcurrent running jobs.
	for i := range jobs.DefaultMaxConcurrent {
		res, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_start_job",
			Arguments: map[string]any{
				"task":          "Concurrent task",
				"steps":         50,
				"step_delay_ms": 100,
			},
		})
		if err != nil {
			t.Fatalf("app_start_job #%d: %v", i+1, err)
		}
		if res.IsError {
			t.Fatalf("app_start_job #%d unexpectedly failed: %+v", i+1, res)
		}
	}

	// Next concurrent start must return a tool error referencing the concurrency limit.
	overRes, err := uiSession.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_start_job",
		Arguments: map[string]any{
			"task":          "Overflow task",
			"steps":         5,
			"step_delay_ms": 50,
		},
	})
	if err != nil {
		t.Fatalf("overflow app_start_job protocol error: %v", err)
	}
	if !overRes.IsError {
		t.Fatal("expected IsError=true when exceeding jobs.DefaultMaxConcurrent")
	}
}
