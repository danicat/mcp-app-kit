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
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/danicat/mcp-app-kit/bind"
	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/danicat/mcp-app-kit/pathguard"
	"github.com/danicat/mcp-app-kit/scratch"
	"github.com/danicat/mcp-app-kit/settings"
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

func connectTestServer(t *testing.T, caps *mcp.ClientCapabilities) (*mcp.ClientSession, *bind.Store[workspaceBinding], *scratch.Store) {
	t.Helper()

	guard, err := pathguard.New(pathguard.Config{})
	if err != nil {
		t.Fatalf("pathguard.New() error = %v", err)
	}
	dataDir := t.TempDir()
	scratchStore, err := scratch.NewStore(scratch.Options{
		DataDir:   dataDir,
		AppScheme: scratchScheme,
		Guard:     guard,
	})
	if err != nil {
		t.Fatalf("scratch.NewStore() error = %v", err)
	}
	bindStore := bind.NewStoreWithValidator[workspaceBinding](
		bind.Options{
			TTL:     5 * time.Second,
			MaxWait: 2 * time.Second,
		},
		bind.RejectScratchWorkspace(scratchStore.RootDir(), func(b workspaceBinding) string {
			return b.Workspace
		}),
	)
	settingsStore, err := settings.NewStore(settings.Options{
		AppName: "sidepanel-example",
		DataDir: dataDir,
		Defaults: map[string]any{
			"show_hidden":    false,
			"theme":          "host",
			"toolbar_layout": "wrap",
		},
	})
	if err != nil {
		t.Fatalf("settings.NewStore() error = %v", err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	server, err := newServer(guard, bindStore, scratchStore, settingsStore, logger)
	if err != nil {
		t.Fatalf("newServer() error = %v", err)
	}

	ctx := context.Background()
	t1, t2 := mcp.NewInMemoryTransports()
	serverSession, err := server.Connect(ctx, t1, nil)
	if err != nil {
		t.Fatalf("server.Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = serverSession.Close() })

	client := mcp.NewClient(&mcp.Implementation{
		Name:    "sidepanel-test-client",
		Version: "0.3.1",
	}, &mcp.ClientOptions{
		Capabilities: caps,
	})
	clientSession, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatalf("client.Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = clientSession.Close() })

	return clientSession, bindStore, scratchStore
}

func makeSampleWorkspace(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("# Demo\n"), 0o600); err != nil {
		t.Fatalf("write README.md: %v", err)
	}
	subDir := filepath.Join(dir, "docs")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatalf("mkdir docs: %v", err)
	}
	if err := os.WriteFile(filepath.Join(subDir, "guide.md"), []byte("Guide\n"), 0o600); err != nil {
		t.Fatalf("write docs/guide.md: %v", err)
	}
	sshDir := filepath.Join(dir, ".ssh")
	if err := os.MkdirAll(sshDir, 0o700); err != nil {
		t.Fatalf("mkdir .ssh: %v", err)
	}
	if err := os.WriteFile(filepath.Join(sshDir, "id_ed25519"), []byte("dummy"), 0o600); err != nil {
		t.Fatalf("write .ssh/id_ed25519: %v", err)
	}
	return dir
}

func uiExtensionsCaps() *mcp.ClientCapabilities {
	return &mcp.ClientCapabilities{
		Extensions: map[string]any{
			mcpui.UIExtensionID: map[string]any{},
		},
	}
}

func uiExperimentalCaps() *mcp.ClientCapabilities {
	return &mcp.ClientCapabilities{
		Experimental: map[string]any{
			mcpui.UIExtensionID: map[string]any{},
		},
	}
}

func TestOpenSidepanelScratchIsolationAndResources(t *testing.T) {
	isolateTestEnv(t)

	ctx := context.Background()
	cs, _, _ := connectTestServer(t, uiExtensionsCaps())
	ws := makeSampleWorkspace(t)

	// 1. Empty {} launch opens directly in an isolated scratchpad session.
	res1, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_sidepanel",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("CallTool(open_sidepanel {}) error = %v", err)
	}
	if res1.IsError {
		t.Fatalf("CallTool(open_sidepanel {}) IsError = true, content = %#v", res1.Content)
	}
	sc1, ok := res1.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("StructuredContent = %T, want map[string]any", res1.StructuredContent)
	}
	if sc1["workspace"] != "" {
		t.Fatalf("workspace = %#v, want empty string", sc1["workspace"])
	}
	sess1, _ := sc1["scratch_session_id"].(string)
	uri1, _ := sc1["scratch_uri"].(string)
	content1, _ := sc1["scratch_content"].(string)
	if sess1 == "" {
		t.Fatalf("scratch_session_id is empty: %#v", sc1)
	}
	wantURI1 := fmt.Sprintf("sidepanel://scratch/%s/notes.md", sess1)
	if uri1 != wantURI1 {
		t.Fatalf("scratch_uri = %q, want %q", uri1, wantURI1)
	}
	if content1 != initialScratchNote {
		t.Fatalf("scratch_content = %q, want initial note", content1)
	}

	// Verify initial scratch note is readable via resources/read.
	readInit, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri1})
	if err != nil {
		t.Fatalf("ReadResource(%s) error = %v", uri1, err)
	}
	if len(readInit.Contents) != 1 || readInit.Contents[0].Text != initialScratchNote {
		t.Fatalf("ReadResource(%s) contents = %#v, want initial note", uri1, readInit.Contents)
	}
	if readInit.Contents[0].MIMEType != "text/markdown" {
		t.Fatalf("MIMEType = %q, want text/markdown", readInit.Contents[0].MIMEType)
	}

	// 2. Save updated content via UI-gated app_save_scratch and verify via resources/read.
	updatedContent := "# Draft\n\nUpdated scratchpad content for session 1.\n"
	saveRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_save_scratch",
		Arguments: map[string]any{
			"session_id": sess1,
			"name":       "notes.md",
			"content":    updatedContent,
		},
	})
	if err != nil {
		t.Fatalf("CallTool(app_save_scratch) error = %v", err)
	}
	if saveRes.IsError {
		t.Fatalf("app_save_scratch IsError = true, content = %#v", saveRes.Content)
	}
	saveSC := saveRes.StructuredContent.(map[string]any)
	if saveSC["uri"] != uri1 {
		t.Fatalf("save uri = %#v, want %q", saveSC["uri"], uri1)
	}
	fileMeta, ok := saveSC["file"].(map[string]any)
	if !ok || fileMeta["uri"] != uri1 || fileMeta["session_id"] != sess1 || fileMeta["name"] != "notes.md" {
		t.Fatalf("save file meta = %#v, want session %q / notes.md", saveSC["file"], sess1)
	}

	readUpdated, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri1})
	if err != nil {
		t.Fatalf("ReadResource(%s) after save error = %v", uri1, err)
	}
	if len(readUpdated.Contents) != 1 || readUpdated.Contents[0].Text != updatedContent {
		t.Fatalf("ReadResource(%s) after save = %#v, want %q", uri1, readUpdated.Contents, updatedContent)
	}

	// 3. Bind with an explicit workspace.
	boundRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_sidepanel",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil {
		t.Fatalf("CallTool(open_sidepanel bound) error = %v", err)
	}
	if boundRes.IsError {
		t.Fatalf("CallTool(open_sidepanel bound) IsError = true, content = %#v", boundRes.Content)
	}
	boundSC := boundRes.StructuredContent.(map[string]any)
	if boundSC["workspace"] == "" {
		t.Fatalf("bound workspace is empty: %#v", boundSC)
	}

	// 4. Subsequent empty {} call must still be unbound (zero process-global workspace state)
	// AND must create a brand-new isolated scratch session unaffected by session 1.
	res2, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_sidepanel",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("second CallTool(open_sidepanel {}) error = %v", err)
	}
	sc2 := res2.StructuredContent.(map[string]any)
	if sc2["workspace"] != "" {
		t.Fatalf("second empty open_sidepanel leaked workspace state: %#v", sc2)
	}
	sess2, _ := sc2["scratch_session_id"].(string)
	uri2, _ := sc2["scratch_uri"].(string)
	if sess2 == "" || sess2 == sess1 {
		t.Fatalf("second scratch session ID = %q, want distinct non-empty session from %q", sess2, sess1)
	}
	if uri2 == uri1 {
		t.Fatalf("second scratch URI = %q, want distinct URI from %q", uri2, uri1)
	}

	read2, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri2})
	if err != nil {
		t.Fatalf("ReadResource(%s) error = %v", uri2, err)
	}
	if len(read2.Contents) != 1 || read2.Contents[0].Text != initialScratchNote {
		t.Fatalf("session 2 content = %#v, want untouched initial note", read2.Contents)
	}
}

func TestAppSaveScratchCapabilitiesAndValidation(t *testing.T) {
	isolateTestEnv(t)

	ctx := context.Background()

	t.Run("non_ui_client_rejected", func(t *testing.T) {
		cs, _, _ := connectTestServer(t, &mcp.ClientCapabilities{})

		openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name:      "open_sidepanel",
			Arguments: map[string]any{},
		})
		if err != nil || openRes.IsError {
			t.Fatalf("open_sidepanel {} failed: err=%v res=%#v", err, openRes)
		}
		sc := openRes.StructuredContent.(map[string]any)

		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_save_scratch",
			Arguments: map[string]any{
				"session_id": sc["scratch_session_id"],
				"name":       "notes.md",
				"content":    "blocked",
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_save_scratch) protocol error = %v", err)
		}
		if !res.IsError {
			t.Fatalf("app_save_scratch IsError = false for non-UI client, want true")
		}
		tc, ok := res.Content[0].(*mcp.TextContent)
		if !ok || !strings.Contains(tc.Text, mcpui.UIExtensionID) {
			t.Fatalf("error content = %#v, want message mentioning %s", res.Content[0], mcpui.UIExtensionID)
		}
	})

	t.Run("rejects_traversal_and_unknown_session", func(t *testing.T) {
		cs, _, _ := connectTestServer(t, uiExtensionsCaps())

		openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name:      "open_sidepanel",
			Arguments: map[string]any{},
		})
		if err != nil || openRes.IsError {
			t.Fatalf("open_sidepanel {} failed: err=%v res=%#v", err, openRes)
		}
		sessID := openRes.StructuredContent.(map[string]any)["scratch_session_id"].(string)

		badCases := []struct {
			name string
			args map[string]any
		}{
			{
				name: "missing_session",
				args: map[string]any{"session_id": "", "name": "notes.md", "content": "x"},
			},
			{
				name: "unknown_session",
				args: map[string]any{"session_id": "nonexistent_session_1234", "name": "notes.md", "content": "x"},
			},
			{
				name: "traversal_filename",
				args: map[string]any{"session_id": sessID, "name": "../escape.md", "content": "x"},
			},
		}

		for _, tc := range badCases {
			t.Run(tc.name, func(t *testing.T) {
				res, err := cs.CallTool(ctx, &mcp.CallToolParams{
					Name:      "app_save_scratch",
					Arguments: tc.args,
				})
				if err != nil {
					t.Fatalf("CallTool() protocol error = %v", err)
				}
				if !res.IsError {
					t.Fatalf("app_save_scratch(%+v) IsError = false, want true", tc.args)
				}
			})
		}
	})
}

func TestConnectWorkspaceBindTokenRendezvous(t *testing.T) {
	isolateTestEnv(t)

	ctx := context.Background()
	cs, _, _ := connectTestServer(t, uiExtensionsCaps())
	ws := makeSampleWorkspace(t)
	resolvedWS, err := canonicalWorkspace(ws)
	if err != nil {
		t.Fatalf("canonicalWorkspace() error = %v", err)
	}

	t.Run("fulfill_before_wait_and_single_use_deletion", func(t *testing.T) {
		token := "tok_fulfill_first_0123456789"

		openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "open_sidepanel",
			Arguments: map[string]any{
				"workspace":  ws,
				"target":     "README.md",
				"bind_token": token,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(open_sidepanel) error = %v", err)
		}
		if openRes.IsError {
			t.Fatalf("open_sidepanel returned error: %#v", openRes.Content)
		}

		waitRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_wait_bind",
			Arguments: map[string]any{
				"bind_token": token,
				"timeout_ms": 500,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_wait_bind #1) error = %v", err)
		}
		if waitRes.IsError {
			t.Fatalf("app_wait_bind #1 returned error: %#v", waitRes.Content)
		}
		sc := waitRes.StructuredContent.(map[string]any)
		if sc["status"] != "bound" {
			t.Fatalf("status = %#v, want bound", sc["status"])
		}
		if sc["workspace"] != resolvedWS {
			t.Fatalf("workspace = %#v, want %q", sc["workspace"], resolvedWS)
		}
		if sc["target"] != "README.md" {
			t.Fatalf("target = %#v, want README.md", sc["target"])
		}

		// Replaying the same bind_token must NOT return the consumed binding.
		replayRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_wait_bind",
			Arguments: map[string]any{
				"bind_token": token,
				"timeout_ms": 40,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_wait_bind replay) error = %v", err)
		}
		if replayRes.IsError {
			t.Fatalf("app_wait_bind replay returned error: %#v", replayRes.Content)
		}
		replaySC := replayRes.StructuredContent.(map[string]any)
		if replaySC["status"] != "pending" {
			t.Fatalf("replay status = %#v, want pending", replaySC["status"])
		}
	})

	t.Run("rejects_short_bind_token", func(t *testing.T) {
		shortToken := strings.Repeat("a", bind.MinTokenLen-1)
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_wait_bind",
			Arguments: map[string]any{
				"bind_token": shortToken,
				"timeout_ms": 50,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_wait_bind short) protocol error = %v", err)
		}
		if !res.IsError {
			t.Fatalf("app_wait_bind with %d-char token succeeded, want error (MinTokenLen=%d)", len(shortToken), bind.MinTokenLen)
		}
	})

	t.Run("wait_before_fulfill", func(t *testing.T) {
		token := "tok_wait_first_0123456789abcdef"

		type waitOutcome struct {
			res *mcp.CallToolResult
			err error
		}
		done := make(chan waitOutcome, 1)
		go func() {
			res, err := cs.CallTool(ctx, &mcp.CallToolParams{
				Name: "app_wait_bind",
				Arguments: map[string]any{
					"bind_token": token,
					"timeout_ms": 2000,
				},
			})
			done <- waitOutcome{res: res, err: err}
		}()

		// Give the waiter goroutine a brief window to enter Wait before fulfilling.
		time.Sleep(25 * time.Millisecond)

		openRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "open_sidepanel",
			Arguments: map[string]any{
				"workspace":  ws,
				"bind_token": token,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(open_sidepanel) error = %v", err)
		}
		if openRes.IsError {
			t.Fatalf("open_sidepanel returned error: %#v", openRes.Content)
		}

		outcome := <-done
		if outcome.err != nil {
			t.Fatalf("CallTool(app_wait_bind) error = %v", outcome.err)
		}
		if outcome.res.IsError {
			t.Fatalf("app_wait_bind returned error: %#v", outcome.res.Content)
		}
		sc := outcome.res.StructuredContent.(map[string]any)
		if sc["status"] != "bound" || sc["workspace"] != resolvedWS {
			t.Fatalf("wait_before_fulfill result = %#v, want bound workspace %q", sc, resolvedWS)
		}

		// Replaying after consumption must return pending.
		replayRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_wait_bind",
			Arguments: map[string]any{
				"bind_token": token,
				"timeout_ms": 40,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_wait_bind replay) error = %v", err)
		}
		replaySC := replayRes.StructuredContent.(map[string]any)
		if replaySC["status"] != "pending" {
			t.Fatalf("replay status = %#v, want pending", replaySC["status"])
		}
	})
}

func TestAppListFilesCapabilitiesAndPathGuard(t *testing.T) {
	isolateTestEnv(t)

	ctx := context.Background()
	ws := makeSampleWorkspace(t)

	// 1. UI-capable client via Extensions succeeds.
	t.Run("extensions_capability_succeeds", func(t *testing.T) {
		cs, _, _ := connectTestServer(t, uiExtensionsCaps())

		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_list_files",
			Arguments: map[string]any{
				"workspace": ws,
				"path":      "docs",
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_list_files) error = %v", err)
		}
		if res.IsError {
			t.Fatalf("app_list_files IsError = true, content = %#v", res.Content)
		}
		sc := res.StructuredContent.(map[string]any)
		if sc["path"] != "docs" {
			t.Fatalf("path = %#v, want docs", sc["path"])
		}
		entries, ok := sc["entries"].([]any)
		if !ok || len(entries) != 1 {
			t.Fatalf("entries = %#v, want 1 entry (guide.md)", sc["entries"])
		}
		first := entries[0].(map[string]any)
		if first["name"] != "guide.md" || first["rel_path"] != "docs/guide.md" {
			t.Fatalf("entries[0] = %#v, want guide.md", first)
		}
	})

	// 2. UI-capable client via Experimental succeeds.
	t.Run("experimental_capability_succeeds", func(t *testing.T) {
		cs, _, _ := connectTestServer(t, uiExperimentalCaps())

		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_list_files",
			Arguments: map[string]any{
				"workspace": ws,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_list_files) error = %v", err)
		}
		if res.IsError {
			t.Fatalf("app_list_files IsError = true, content = %#v", res.Content)
		}
		sc := res.StructuredContent.(map[string]any)
		entries, ok := sc["entries"].([]any)
		if !ok || len(entries) != 2 {
			t.Fatalf("entries = %#v, want 2 entries (docs, README.md)", sc["entries"])
		}
	})

	// 3. Non-UI CLI client is rejected.
	t.Run("non_ui_client_rejected", func(t *testing.T) {
		cs, _, _ := connectTestServer(t, &mcp.ClientCapabilities{})

		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_list_files",
			Arguments: map[string]any{
				"workspace": ws,
			},
		})
		if err != nil {
			t.Fatalf("CallTool(app_list_files) protocol error = %v", err)
		}
		if !res.IsError {
			t.Fatalf("app_list_files IsError = false for non-UI client, want true")
		}
		tc, ok := res.Content[0].(*mcp.TextContent)
		if !ok || !strings.Contains(tc.Text, mcpui.UIExtensionID) {
			t.Fatalf("error content = %#v, want message mentioning %s", res.Content[0], mcpui.UIExtensionID)
		}
	})

	// 4. Path traversal and denylist paths are blocked.
	t.Run("blocks_traversal_and_denylist", func(t *testing.T) {
		cs, _, _ := connectTestServer(t, uiExtensionsCaps())

		blocked := []struct {
			name string
			args map[string]any
		}{
			{
				name: "parent_traversal",
				args: map[string]any{"workspace": ws, "path": ".."},
			},
			{
				name: "nested_parent_traversal",
				args: map[string]any{"workspace": ws, "path": "docs/../../etc"},
			},
			{
				name: "denylist_ssh_subdir",
				args: map[string]any{"workspace": ws, "path": ".ssh"},
			},
			{
				name: "denylist_ssh_root",
				args: map[string]any{"workspace": filepath.Join(ws, ".ssh")},
			},
		}

		for _, tc := range blocked {
			t.Run(tc.name, func(t *testing.T) {
				res, err := cs.CallTool(ctx, &mcp.CallToolParams{
					Name:      "app_list_files",
					Arguments: tc.args,
				})
				if err != nil {
					t.Fatalf("CallTool() protocol error = %v", err)
				}
				if !res.IsError {
					t.Fatalf("app_list_files(%+v) IsError = false, want true", tc.args)
				}
			})
		}
	})
}

func TestEmptyHomeExecutionAndUIResource(t *testing.T) {
	isolateTestEnv(t)

	ctx := context.Background()
	cs, _, _ := connectTestServer(t, uiExtensionsCaps())
	ws := makeSampleWorkspace(t)

	// Verify UI resource serves embedded app.html with MCP Apps MIME type.
	res, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: resourceURI})
	if err != nil {
		t.Fatalf("ReadResource(%s) error = %v", resourceURI, err)
	}
	if len(res.Contents) != 1 {
		t.Fatalf("len(Contents) = %d, want 1", len(res.Contents))
	}
	if res.Contents[0].MIMEType != mcpui.AppResourceMIME {
		t.Fatalf("MIMEType = %q, want %q", res.Contents[0].MIMEType, mcpui.AppResourceMIME)
	}
	if !strings.Contains(res.Contents[0].Text, "Sidepanel Example") {
		t.Fatalf("embedded app.html missing expected title")
	}

	// Verify open_sidepanel works cleanly with an empty HOME directory.
	callRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_sidepanel",
		Arguments: map[string]any{"workspace": ws},
	})
	if err != nil {
		t.Fatalf("CallTool(open_sidepanel) under empty HOME error = %v", err)
	}
	if callRes.IsError {
		t.Fatalf("open_sidepanel under empty HOME returned error: %#v", callRes.Content)
	}
}

func TestBindErrorRejectionAndTwoTierSettingsTools(t *testing.T) {
	isolateTestEnv(t)
	ctx := context.Background()
	cs, _, _ := connectTestServer(t, uiExtensionsCaps())
	ws := makeSampleWorkspace(t)

	// 1. Agent-callable bind rejection via open_sidepanel(bind_token, bind_error) wakes app_wait_bind immediately.
	token := "reject_bind_token_0123456789abcd"
	reason := "No active workspace is open in this conversation."

	waitCh := make(chan *mcp.CallToolResult, 1)
	go func() {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{
			Name: "app_wait_bind",
			Arguments: map[string]any{
				"bind_token": token,
				"timeout_ms": 2000,
			},
		})
		if err != nil {
			t.Errorf("app_wait_bind error = %v", err)
			return
		}
		waitCh <- res
	}()

	time.Sleep(25 * time.Millisecond)
	rejRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "open_sidepanel",
		Arguments: map[string]any{
			"bind_token": token,
			"bind_error": reason,
		},
	})
	if err != nil || rejRes.IsError {
		t.Fatalf("open_sidepanel(bind_error) = (%#v, %v)", rejRes, err)
	}

	waitRes := <-waitCh
	if waitRes.IsError {
		t.Fatalf("app_wait_bind returned tool error: %#v", waitRes.Content)
	}
	sc, _ := waitRes.StructuredContent.(map[string]any)
	if sc["status"] != "rejected" || sc["reason"] != reason {
		t.Fatalf("app_wait_bind structured = %#v, want status=rejected reason=%q", sc, reason)
	}

	// 2. Two-tier settings tools: General + Workspace override + Reset back to General.
	saveGlobal, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_save_settings",
		Arguments: map[string]any{
			"scope":     "global",
			"workspace": ws,
			"patch":     map[string]any{"theme": "dark"},
		},
	})
	if err != nil || saveGlobal.IsError {
		t.Fatalf("app_save_settings(global) = (%#v, %v)", saveGlobal, err)
	}

	saveWS, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_save_settings",
		Arguments: map[string]any{
			"scope":     "workspace",
			"workspace": ws,
			"patch":     map[string]any{"theme": "light", "show_hidden": true},
		},
	})
	if err != nil || saveWS.IsError {
		t.Fatalf("app_save_settings(workspace) = (%#v, %v)", saveWS, err)
	}
	wsSnap, _ := saveWS.StructuredContent.(map[string]any)
	eff, _ := wsSnap["effective"].(map[string]any)
	if eff["theme"] != "light" || eff["show_hidden"] != true {
		t.Fatalf("workspace effective = %#v, want theme=light show_hidden=true", eff)
	}

	resetRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "app_reset_workspace_setting",
		Arguments: map[string]any{
			"workspace": ws,
			"key":       "theme",
		},
	})
	if err != nil || resetRes.IsError {
		t.Fatalf("app_reset_workspace_setting(theme) = (%#v, %v)", resetRes, err)
	}
	resetSnap, _ := resetRes.StructuredContent.(map[string]any)
	resetEff, _ := resetSnap["effective"].(map[string]any)
	if resetEff["theme"] != "dark" {
		t.Fatalf("effective theme after reset = %v, want dark (General)", resetEff["theme"])
	}
}

func TestScratchWorkspaceRejection(t *testing.T) {
	isolateTestEnv(t)

	ctx := context.Background()
	cs, bindStore, scratchStore := connectTestServer(t, uiExtensionsCaps())

	sess, err := scratchStore.NewSession()
	if err != nil {
		t.Fatalf("scratchStore.NewSession() error = %v", err)
	}

	// 1. open_sidepanel must reject both the scratch root and any scratch session directory.
	for _, tc := range []struct {
		name string
		dir  string
	}{
		{name: "scratch_root", dir: scratchStore.RootDir()},
		{name: "scratch_session_dir", dir: sess.Dir},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res, callErr := cs.CallTool(ctx, &mcp.CallToolParams{
				Name: "open_sidepanel",
				Arguments: map[string]any{
					"workspace":  tc.dir,
					"bind_token": "tok_scratch_reject_0123456789ab",
				},
			})
			if callErr != nil {
				t.Fatalf("CallTool(open_sidepanel %s) protocol error = %v", tc.name, callErr)
			}
			if !res.IsError {
				t.Fatalf("open_sidepanel(%s) IsError = false, want true", tc.dir)
			}
			tcText, ok := res.Content[0].(*mcp.TextContent)
			if !ok || !strings.Contains(tcText.Text, bind.ErrScratchWorkspace.Error()) {
				t.Fatalf("open_sidepanel(%s) error = %#v, want substring %q", tc.dir, res.Content[0], bind.ErrScratchWorkspace.Error())
			}
		})
	}

	// 2. bindStore.Fulfill directly enforces bind.RejectScratchWorkspace with bind.ErrScratchWorkspace.
	if err := bindStore.Fulfill("tok_direct_scratch_0123456789ab", workspaceBinding{Workspace: sess.Dir}); !errors.Is(err, bind.ErrScratchWorkspace) {
		t.Fatalf("bindStore.Fulfill(scratch dir) error = %v, want errors.Is(_, bind.ErrScratchWorkspace)", err)
	}
}

func TestFilePickerToolsUnboundBoundAndScratchGuard(t *testing.T) {
	homeDir := isolateTestEnv(t)

	ctx := context.Background()
	cs, _, scratchStore := connectTestServer(t, uiExtensionsCaps())
	ws := makeSampleWorkspace(t)

	// 1. Unbound ($HOME) save -> list -> open round-trip.
	unboundSaveRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "save_picker_file",
		Arguments: map[string]any{
			"path":    filepath.Join(homeDir, "draft.md"),
			"content": "# Home Draft\n",
		},
	})
	if err != nil || unboundSaveRes.IsError {
		t.Fatalf("save_picker_file(unbound) = (%#v, %v)", unboundSaveRes, err)
	}
	unboundSaveSC := unboundSaveRes.StructuredContent.(map[string]any)
	savedHomePath, _ := unboundSaveSC["saved_path"].(string)
	if !strings.HasSuffix(savedHomePath, "draft.md") {
		t.Fatalf("unbound saved_path = %q, want suffix draft.md", savedHomePath)
	}

	unboundListRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_picker_dir",
		Arguments: map[string]any{},
	})
	if err != nil || unboundListRes.IsError {
		t.Fatalf("list_picker_dir(unbound) = (%#v, %v)", unboundListRes, err)
	}
	unboundListSC := unboundListRes.StructuredContent.(map[string]any)
	if unboundListSC["root_label"] != "Home ($HOME)" {
		t.Fatalf("unbound root_label = %#v, want Home ($HOME)", unboundListSC["root_label"])
	}

	unboundOpenRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "open_picker_file",
		Arguments: map[string]any{
			"path": savedHomePath,
		},
	})
	if err != nil || unboundOpenRes.IsError {
		t.Fatalf("open_picker_file(unbound) = (%#v, %v)", unboundOpenRes, err)
	}
	unboundOpenSC := unboundOpenRes.StructuredContent.(map[string]any)
	if unboundOpenSC["content"] != "# Home Draft\n" {
		t.Fatalf("unbound opened content = %#v, want # Home Draft\\n", unboundOpenSC["content"])
	}

	// 2. Bound (workspace) list -> save -> open round-trip.
	boundListRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "list_picker_dir",
		Arguments: map[string]any{
			"workspace": ws,
			"dir":       "docs",
		},
	})
	if err != nil || boundListRes.IsError {
		t.Fatalf("list_picker_dir(bound docs) = (%#v, %v)", boundListRes, err)
	}
	boundListSC := boundListRes.StructuredContent.(map[string]any)
	if boundListSC["root_label"] != "Workspace" {
		t.Fatalf("bound root_label = %#v, want Workspace", boundListSC["root_label"])
	}
	docsDir, _ := boundListSC["current_dir"].(string)

	boundSaveRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "save_picker_file",
		Arguments: map[string]any{
			"workspace": ws,
			"path":      filepath.Join(docsDir, "saved.md"),
			"content":   "# Workspace Saved\n",
		},
	})
	if err != nil || boundSaveRes.IsError {
		t.Fatalf("save_picker_file(bound) = (%#v, %v)", boundSaveRes, err)
	}
	boundSavedPath, _ := boundSaveRes.StructuredContent.(map[string]any)["saved_path"].(string)

	boundOpenRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "open_picker_file",
		Arguments: map[string]any{
			"workspace": ws,
			"path":      boundSavedPath,
		},
	})
	if err != nil || boundOpenRes.IsError {
		t.Fatalf("open_picker_file(bound) = (%#v, %v)", boundOpenRes, err)
	}
	if boundOpenRes.StructuredContent.(map[string]any)["content"] != "# Workspace Saved\n" {
		t.Fatalf("bound opened content = %#v, want # Workspace Saved\\n", boundOpenRes.StructuredContent)
	}

	// 3. Reject saving into scratch directory or escaping workspace.
	sess, err := scratchStore.NewSession()
	if err != nil {
		t.Fatalf("scratchStore.NewSession() error = %v", err)
	}
	scratchSaveRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "save_picker_file",
		Arguments: map[string]any{
			"path":    filepath.Join(sess.Dir, "illegal.md"),
			"content": "blocked",
		},
	})
	if err != nil {
		t.Fatalf("save_picker_file(scratch) protocol error = %v", err)
	}
	if !scratchSaveRes.IsError {
		t.Fatalf("save_picker_file(scratch) IsError = false, want true")
	}

	escapeRes, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name: "save_picker_file",
		Arguments: map[string]any{
			"workspace": ws,
			"path":      "../escape.md",
			"content":   "blocked",
		},
	})
	if err != nil {
		t.Fatalf("save_picker_file(escape) protocol error = %v", err)
	}
	if !escapeRes.IsError {
		t.Fatalf("save_picker_file(escape) IsError = false, want true")
	}

	// 4. Non-UI client is rejected for picker tools.
	nonUI, _, _ := connectTestServer(t, &mcp.ClientCapabilities{})
	nonUIRes, err := nonUI.CallTool(ctx, &mcp.CallToolParams{
		Name:      "list_picker_dir",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("non-UI list_picker_dir protocol error = %v", err)
	}
	if !nonUIRes.IsError {
		t.Fatalf("non-UI list_picker_dir IsError = false, want true")
	}
}
