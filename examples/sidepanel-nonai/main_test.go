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
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func connectTestServer(t *testing.T, caps *mcp.ClientCapabilities) (*mcp.ClientSession, *bind.Store[workspaceBinding]) {
	t.Helper()

	guard, err := pathguard.New(pathguard.Config{})
	if err != nil {
		t.Fatalf("pathguard.New() error = %v", err)
	}
	store := bind.NewStore[workspaceBinding](bind.Options{
		TTL:     5 * time.Second,
		MaxWait: 2 * time.Second,
	})
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	server, err := newServer(guard, store, logger)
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
		Version: "0.1.0",
	}, &mcp.ClientOptions{
		Capabilities: caps,
	})
	clientSession, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatalf("client.Connect() error = %v", err)
	}
	t.Cleanup(func() { _ = clientSession.Close() })

	return clientSession, store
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

func TestOpenSidepanelUnboundAndStateless(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs, _ := connectTestServer(t, uiExtensionsCaps())
	ws := makeSampleWorkspace(t)

	// 1. Empty {} launch returns unbound payload.
	res, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_sidepanel",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("CallTool(open_sidepanel {}) error = %v", err)
	}
	if res.IsError {
		t.Fatalf("CallTool(open_sidepanel {}) IsError = true, content = %#v", res.Content)
	}
	sc, ok := res.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("StructuredContent = %T, want map[string]any", res.StructuredContent)
	}
	if sc["workspace"] != "" {
		t.Fatalf("workspace = %#v, want empty string", sc["workspace"])
	}
	if sc["needs_workspace"] != true {
		t.Fatalf("needs_workspace = %#v, want true", sc["needs_workspace"])
	}

	// 2. Bind with an explicit workspace.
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
	if boundSC["needs_workspace"] != false {
		t.Fatalf("needs_workspace = %#v, want false", boundSC["needs_workspace"])
	}

	// 3. Subsequent empty {} call must STILL be unbound (zero process-global workspace state).
	res2, err := cs.CallTool(ctx, &mcp.CallToolParams{
		Name:      "open_sidepanel",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatalf("second CallTool(open_sidepanel {}) error = %v", err)
	}
	sc2 := res2.StructuredContent.(map[string]any)
	if sc2["workspace"] != "" || sc2["needs_workspace"] != true {
		t.Fatalf("second empty open_sidepanel leaked workspace state: %#v", sc2)
	}
}

func TestConnectWorkspaceBindTokenRendezvous(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	cs, _ := connectTestServer(t, uiExtensionsCaps())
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
	t.Parallel()

	ctx := context.Background()
	ws := makeSampleWorkspace(t)

	// 1. UI-capable client via Extensions succeeds.
	t.Run("extensions_capability_succeeds", func(t *testing.T) {
		t.Parallel()
		cs, _ := connectTestServer(t, uiExtensionsCaps())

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
		t.Parallel()
		cs, _ := connectTestServer(t, uiExperimentalCaps())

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
		t.Parallel()
		cs, _ := connectTestServer(t, &mcp.ClientCapabilities{})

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
		t.Parallel()
		cs, _ := connectTestServer(t, uiExtensionsCaps())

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
	t.Setenv("HOME", t.TempDir())

	ctx := context.Background()
	cs, _ := connectTestServer(t, uiExtensionsCaps())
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
