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

package mcpui_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/danicat/mcp-app-kit/bind"
	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMain(m *testing.M) {
	base, err := os.MkdirTemp("", "mcp-app-kit-mcpui-env-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "create isolated test env dir: %v\n", err)
		os.Exit(1)
	}
	home := filepath.Join(base, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		_ = os.RemoveAll(base)
		fmt.Fprintf(os.Stderr, "create isolated test home: %v\n", err)
		os.Exit(1)
	}
	for k, v := range map[string]string{
		"HOME":            home,
		"USERPROFILE":     home,
		"XDG_CONFIG_HOME": filepath.Join(base, "xdg-config"),
		"XDG_CACHE_HOME":  filepath.Join(base, "xdg-cache"),
		"LOCALAPPDATA":    filepath.Join(base, "localappdata"),
		"APPDATA":         filepath.Join(base, "appdata"),
	} {
		if err := os.Setenv(k, v); err != nil {
			_ = os.RemoveAll(base)
			fmt.Fprintf(os.Stderr, "setenv %s: %v\n", k, err)
			os.Exit(1)
		}
	}
	for _, k := range []string{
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
		_ = os.Unsetenv(k)
	}
	code := m.Run()
	_ = os.RemoveAll(base)
	os.Exit(code)
}

func boolPtr(v bool) *bool { return &v }

func TestToolMeta(t *testing.T) {
	t.Parallel()

	t.Run("valid_aux_pane_and_global", func(t *testing.T) {
		t.Parallel()
		meta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
			ResourceURI: "ui://demo/app.html",
			Visibility:  []string{"model", "app"},
			Entrypoints: []mcpui.Entrypoint{
				{Type: "aux_pane", Title: "Demo", HideFloatingComposer: true},
				{Type: "global", Title: "Demo Full"},
			},
		})
		if err != nil {
			t.Fatalf("ToolMeta() error = %v", err)
		}

		ui, ok := meta["ui"].(map[string]any)
		if !ok {
			t.Fatalf("meta[ui] = %T, want map[string]any", meta["ui"])
		}
		if ui["resourceUri"] != "ui://demo/app.html" {
			t.Fatalf("resourceUri = %v, want ui://demo/app.html", ui["resourceUri"])
		}
		if meta["ui/resourceUri"] != "ui://demo/app.html" {
			t.Fatalf("meta[ui/resourceUri] = %v, want ui://demo/app.html", meta["ui/resourceUri"])
		}
		if !reflect.DeepEqual(ui["visibility"], []string{"model", "app"}) {
			t.Fatalf("visibility = %v, want [model app]", ui["visibility"])
		}

		agy, ok := meta[mcpui.AntigravityUIKey].(map[string]any)
		if !ok {
			t.Fatalf("meta[%s] = %T, want map[string]any", mcpui.AntigravityUIKey, meta[mcpui.AntigravityUIKey])
		}
		eps, ok := agy["entrypoints"].([]map[string]any)
		if !ok || len(eps) != 2 {
			t.Fatalf("entrypoints = %#v, want 2 entries", agy["entrypoints"])
		}
		if eps[0]["type"] != "aux_pane" || eps[0]["title"] != "Demo" || eps[0]["hideFloatingComposer"] != true {
			t.Fatalf("entrypoints[0] = %#v", eps[0])
		}
		if _, hasHide := eps[1]["hideFloatingComposer"]; hasHide {
			t.Fatalf("entrypoints[1] should omit hideFloatingComposer when false: %#v", eps[1])
		}
	})

	t.Run("valid_file_viewer", func(t *testing.T) {
		t.Parallel()
		meta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
			ResourceURI: "ui://viewer/app.html",
			Entrypoints: []mcpui.Entrypoint{
				{Type: "file", Title: "Viewer", Extensions: []string{".md", ".markdown"}},
			},
		})
		if err != nil {
			t.Fatalf("ToolMeta() error = %v", err)
		}
		agy := meta[mcpui.AntigravityUIKey].(map[string]any)
		eps := agy["entrypoints"].([]map[string]any)
		if !reflect.DeepEqual(eps[0]["extensions"], []string{".md", ".markdown"}) {
			t.Fatalf("extensions = %#v", eps[0]["extensions"])
		}
	})

	t.Run("omits_empty_sections", func(t *testing.T) {
		t.Parallel()
		meta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
			ResourceURI: "ui://inline/card.html",
		})
		if err != nil {
			t.Fatalf("ToolMeta() error = %v", err)
		}
		if _, ok := meta[mcpui.AntigravityUIKey]; ok {
			t.Fatalf("expected %s to be omitted when no entrypoints set", mcpui.AntigravityUIKey)
		}
		ui := meta["ui"].(map[string]any)
		if ui["resourceUri"] != "ui://inline/card.html" {
			t.Fatalf("resourceUri = %v, want ui://inline/card.html", ui["resourceUri"])
		}
		if meta["ui/resourceUri"] != "ui://inline/card.html" {
			t.Fatalf("meta[ui/resourceUri] = %v, want ui://inline/card.html", meta["ui/resourceUri"])
		}
		if _, ok := ui["visibility"]; ok {
			t.Fatal("expected visibility to be omitted when empty")
		}
	})

	t.Run("app_only_without_resource_uri_omits_both_resource_uri_keys", func(t *testing.T) {
		t.Parallel()
		meta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
			Visibility: []string{"app"},
		})
		if err != nil {
			t.Fatalf("ToolMeta() error = %v", err)
		}
		if _, ok := meta["ui/resourceUri"]; ok {
			t.Fatalf("meta[ui/resourceUri] present on app-only tool without ResourceURI: %#v", meta)
		}
		ui := meta["ui"].(map[string]any)
		if _, ok := ui["resourceUri"]; ok {
			t.Fatalf("meta[ui][resourceUri] present on app-only tool without ResourceURI: %#v", ui)
		}
		if !reflect.DeepEqual(ui["visibility"], []string{"app"}) {
			t.Fatalf("visibility = %#v, want [app]", ui["visibility"])
		}
	})

	t.Run("wire_list_tools_emits_both_resource_uri_keys", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		server := mcp.NewServer(&mcp.Implementation{Name: "meta-server", Version: "0.1.0"}, nil)
		meta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
			ResourceURI: "ui://pane/app.html",
			Entrypoints: []mcpui.Entrypoint{{Type: "aux_pane", Title: "Pane", HideFloatingComposer: true}},
		})
		if err != nil {
			t.Fatalf("ToolMeta() error = %v", err)
		}
		mcp.AddTool(server, &mcp.Tool{
			Name:        "open_pane",
			Description: "Opens side pane",
			Meta:        meta,
		}, func(_ context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, struct{}, error) {
			return mcpui.StructuredResult("opened", struct{}{})
		})
		mcpui.AddAppTool(server, &mcp.Tool{
			Name:        "app_helper",
			Description: "App-only helper",
		}, func(_ context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, struct{}, error) {
			return mcpui.StructuredResult("ok", struct{}{})
		})

		t1, t2 := mcp.NewInMemoryTransports()
		ss, err := server.Connect(ctx, t1, nil)
		if err != nil {
			t.Fatalf("server.Connect() error = %v", err)
		}
		defer ss.Close()

		client := mcp.NewClient(&mcp.Implementation{Name: "meta-client", Version: "0.1.0"}, nil)
		cs, err := client.Connect(ctx, t2, nil)
		if err != nil {
			t.Fatalf("client.Connect() error = %v", err)
		}
		defer cs.Close()

		listRes, err := cs.ListTools(ctx, nil)
		if err != nil {
			t.Fatalf("ListTools() error = %v", err)
		}
		byName := make(map[string]*mcp.Tool, len(listRes.Tools))
		for _, tool := range listRes.Tools {
			byName[tool.Name] = tool
		}

		openTool := byName["open_pane"]
		if openTool == nil {
			t.Fatal("open_pane missing from ListTools")
		}
		openUI, ok := openTool.Meta["ui"].(map[string]any)
		if !ok || openUI["resourceUri"] != "ui://pane/app.html" {
			t.Fatalf("open_pane _meta.ui.resourceUri = %#v, want ui://pane/app.html", openTool.Meta["ui"])
		}
		if openTool.Meta["ui/resourceUri"] != "ui://pane/app.html" {
			t.Fatalf("open_pane _meta[ui/resourceUri] = %#v, want ui://pane/app.html", openTool.Meta["ui/resourceUri"])
		}

		appTool := byName["app_helper"]
		if appTool == nil {
			t.Fatal("app_helper missing from ListTools")
		}
		if _, ok := appTool.Meta["ui/resourceUri"]; ok {
			t.Fatalf("app_helper unexpectedly emitted _meta[ui/resourceUri]: %#v", appTool.Meta)
		}
		if appUI, ok := appTool.Meta["ui"].(map[string]any); ok {
			if _, hasURI := appUI["resourceUri"]; hasURI {
				t.Fatalf("app_helper unexpectedly emitted _meta.ui.resourceUri: %#v", appUI)
			}
		}
	})

	t.Run("validation_errors", func(t *testing.T) {
		t.Parallel()
		badCases := []struct {
			name string
			opts mcpui.ToolMetaOptions
		}{
			{
				name: "non_ui_scheme",
				opts: mcpui.ToolMetaOptions{ResourceURI: "https://example.com/app.html"},
			},
			{
				name: "bare_ui_scheme",
				opts: mcpui.ToolMetaOptions{ResourceURI: "ui://"},
			},
			{
				name: "entrypoint_without_resource_uri",
				opts: mcpui.ToolMetaOptions{
					Entrypoints: []mcpui.Entrypoint{{Type: "aux_pane"}},
				},
			},
			{
				name: "file_combined_with_aux_pane",
				opts: mcpui.ToolMetaOptions{
					ResourceURI: "ui://bad/app.html",
					Entrypoints: []mcpui.Entrypoint{
						{Type: "file", Extensions: []string{".md"}},
						{Type: "aux_pane"},
					},
				},
			},
			{
				name: "unknown_entrypoint_type",
				opts: mcpui.ToolMetaOptions{
					ResourceURI: "ui://bad/app.html",
					Entrypoints: []mcpui.Entrypoint{{Type: "sidebar"}},
				},
			},
		}

		for _, tc := range badCases {
			t.Run(tc.name, func(t *testing.T) {
				t.Parallel()
				if _, err := mcpui.ToolMeta(tc.opts); err == nil {
					t.Fatalf("ToolMeta(%+v) = nil error, want error", tc.opts)
				}
			})
		}
	})
}

func TestResourceMeta(t *testing.T) {
	t.Parallel()

	t.Run("empty", func(t *testing.T) {
		t.Parallel()
		meta := mcpui.ResourceMeta(mcpui.ResourceMetaOptions{})
		if len(meta) != 0 {
			t.Fatalf("ResourceMeta(empty) = %#v, want empty", meta)
		}
	})

	t.Run("populated", func(t *testing.T) {
		t.Parallel()
		meta := mcpui.ResourceMeta(mcpui.ResourceMetaOptions{
			PrefersBorder: boolPtr(false),
			Scrollable:    boolPtr(false),
			CSP: &mcpui.CSPConfig{
				ConnectDomains:  []string{"https://api.example.com"},
				ResourceDomains: []string{"https://cdn.example.com"},
				FrameDomains:    []string{"https://embed.example.com"},
				BaseURIDomains:  []string{"https://base.example.com"},
			},
		})
		ui := meta["ui"].(map[string]any)
		if ui["prefersBorder"] != false {
			t.Fatalf("prefersBorder = %v, want false", ui["prefersBorder"])
		}
		csp := ui["csp"].(map[string]any)
		if !reflect.DeepEqual(csp["connectDomains"], []string{"https://api.example.com"}) {
			t.Fatalf("connectDomains = %#v", csp["connectDomains"])
		}
		if !reflect.DeepEqual(csp["resourceDomains"], []string{"https://cdn.example.com"}) {
			t.Fatalf("resourceDomains = %#v", csp["resourceDomains"])
		}
		if !reflect.DeepEqual(csp["frameDomains"], []string{"https://embed.example.com"}) {
			t.Fatalf("frameDomains = %#v", csp["frameDomains"])
		}
		if !reflect.DeepEqual(csp["baseUriDomains"], []string{"https://base.example.com"}) {
			t.Fatalf("baseUriDomains = %#v", csp["baseUriDomains"])
		}
		agy := meta[mcpui.AntigravityUIKey].(map[string]any)
		if agy["scrollable"] != false {
			t.Fatalf("scrollable = %v, want false", agy["scrollable"])
		}
	})
}

func TestStructuredResult(t *testing.T) {
	t.Parallel()

	type payload struct {
		Data string `json:"data"`
	}

	res, out, err := mcpui.StructuredResult("summary text", payload{Data: "ok"})
	if err != nil {
		t.Fatalf("StructuredResult() error = %v", err)
	}
	if out.Data != "ok" {
		t.Fatalf("out = %+v, want {Data: ok}", out)
	}
	if res.StructuredContent != nil {
		t.Fatalf("StructuredContent = %#v, want nil (populated by mcp.AddTool)", res.StructuredContent)
	}
	if len(res.Content) != 1 {
		t.Fatalf("len(Content) = %d, want 1", len(res.Content))
	}
	tc, ok := res.Content[0].(*mcp.TextContent)
	if !ok || tc.Text != "summary text" {
		t.Fatalf("Content[0] = %#v, want TextContent(summary text)", res.Content[0])
	}

	// Exceeding MaxToolResultBytes must fail fast.
	oversized := payload{Data: strings.Repeat("x", mcpui.MaxToolResultBytes+1)}
	if _, _, err := mcpui.StructuredResult("too big", oversized); err == nil {
		t.Fatal("StructuredResult(oversized) = nil error, want error")
	}
}

func TestAppStructuredResult(t *testing.T) {
	t.Parallel()

	type payload struct {
		Data string `json:"data"`
	}

	large := payload{Data: strings.Repeat("x", mcpui.MaxToolResultBytes+64*1024)}
	res, out, err := mcpui.AppStructuredResult("large hydration payload", large)
	if err != nil {
		t.Fatalf("AppStructuredResult(large) error = %v", err)
	}
	if len(out.Data) != len(large.Data) {
		t.Fatalf("len(out.Data) = %d, want %d", len(out.Data), len(large.Data))
	}
	if res.StructuredContent != nil {
		t.Fatalf("StructuredContent = %#v, want nil (populated by mcp.AddTool)", res.StructuredContent)
	}
	tc, ok := res.Content[0].(*mcp.TextContent)
	if !ok || tc.Text != "large hydration payload" {
		t.Fatalf("Content[0] = %#v, want TextContent(large hydration payload)", res.Content[0])
	}

	// Unmarshalable values must still fail fast.
	type badPayload struct {
		Ch chan int `json:"ch"`
	}
	if _, _, err := mcpui.AppStructuredResult("bad", badPayload{Ch: make(chan int)}); err == nil {
		t.Fatal("AppStructuredResult(unmarshalable) = nil error, want error")
	}

	// End-to-end check inside AddAppTool with a >1 MiB payload.
	ctx := context.Background()
	server := mcp.NewServer(&mcp.Implementation{Name: "app-res-server", Version: "0.1.0"}, nil)
	mcpui.AddAppTool(server, &mcp.Tool{Name: "app_hydrate"}, func(_ context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, payload, error) {
		return mcpui.AppStructuredResult("hydrated", large)
	})

	t1, t2 := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, t1, nil)
	if err != nil {
		t.Fatalf("server.Connect() error = %v", err)
	}
	defer ss.Close()

	client := mcp.NewClient(&mcp.Implementation{Name: "app-res-client", Version: "0.1.0"}, &mcp.ClientOptions{
		Capabilities: &mcp.ClientCapabilities{
			Extensions: map[string]any{mcpui.UIExtensionID: map[string]any{}},
		},
	})
	cs, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatalf("client.Connect() error = %v", err)
	}
	defer cs.Close()

	callRes, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "app_hydrate", Arguments: map[string]any{}})
	if err != nil {
		t.Fatalf("CallTool(app_hydrate) error = %v", err)
	}
	if callRes.IsError {
		t.Fatalf("CallTool(app_hydrate) IsError = true, content = %#v", callRes.Content)
	}
	sc, ok := callRes.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("StructuredContent = %T, want map[string]any", callRes.StructuredContent)
	}
	gotData, _ := sc["data"].(string)
	if len(gotData) != len(large.Data) {
		t.Fatalf("len(StructuredContent.data) = %d, want %d", len(gotData), len(large.Data))
	}
}

func TestAddAppToolCapabilityGating(t *testing.T) {
	t.Parallel()

	type echoIn struct {
		Message string `json:"message"`
	}
	type echoOut struct {
		Echo string `json:"echo"`
	}

	cases := []struct {
		name     string
		caps     *mcp.ClientCapabilities
		wantErr  bool
		wantEcho string
	}{
		{
			name: "extensions_capability_allowed",
			caps: &mcp.ClientCapabilities{
				Extensions: map[string]any{
					mcpui.UIExtensionID: map[string]any{},
				},
			},
			wantErr:  false,
			wantEcho: "hello",
		},
		{
			name: "experimental_capability_allowed",
			caps: &mcp.ClientCapabilities{
				Experimental: map[string]any{
					mcpui.UIExtensionID: map[string]any{},
				},
			},
			wantErr:  false,
			wantEcho: "hello",
		},
		{
			name:    "missing_capability_blocked",
			caps:    &mcp.ClientCapabilities{},
			wantErr: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()

			server := mcp.NewServer(&mcp.Implementation{Name: "test-server", Version: "0.1.0"}, nil)
			origTool := &mcp.Tool{
				Name:        "app_echo",
				Description: "Echoes a message to the UI",
			}
			mcpui.AddAppTool(server, origTool, func(_ context.Context, _ *mcp.CallToolRequest, in echoIn) (*mcp.CallToolResult, echoOut, error) {
				return mcpui.StructuredResult("echo: "+in.Message, echoOut{Echo: in.Message})
			})

			// Caller's original Tool must not be mutated.
			if origTool.Meta != nil {
				t.Fatalf("AddAppTool mutated caller Tool.Meta: %#v", origTool.Meta)
			}

			t1, t2 := mcp.NewInMemoryTransports()
			serverSession, err := server.Connect(ctx, t1, nil)
			if err != nil {
				t.Fatalf("server.Connect() error = %v", err)
			}
			defer serverSession.Close()

			client := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "0.1.0"}, &mcp.ClientOptions{
				Capabilities: tc.caps,
			})
			clientSession, err := client.Connect(ctx, t2, nil)
			if err != nil {
				t.Fatalf("client.Connect() error = %v", err)
			}
			defer clientSession.Close()

			// Verify tool metadata advertises visibility: ["app"].
			listRes, err := clientSession.ListTools(ctx, nil)
			if err != nil {
				t.Fatalf("ListTools() error = %v", err)
			}
			if len(listRes.Tools) != 1 {
				t.Fatalf("len(Tools) = %d, want 1", len(listRes.Tools))
			}
			uiMeta, ok := listRes.Tools[0].Meta["ui"].(map[string]any)
			if !ok {
				t.Fatalf("listed tool Meta[ui] = %#v", listRes.Tools[0].Meta)
			}
			vis, ok := uiMeta["visibility"].([]any)
			if !ok || len(vis) != 1 || vis[0] != "app" {
				t.Fatalf("listed tool visibility = %#v, want [app]", uiMeta["visibility"])
			}

			res, err := clientSession.CallTool(ctx, &mcp.CallToolParams{
				Name:      "app_echo",
				Arguments: map[string]any{"message": "hello"},
			})
			if err != nil {
				t.Fatalf("CallTool() protocol error = %v", err)
			}

			if tc.wantErr {
				if !res.IsError {
					t.Fatalf("CallTool() IsError = false, want true")
				}
				txt, ok := res.Content[0].(*mcp.TextContent)
				if !ok || !strings.Contains(txt.Text, mcpui.UIExtensionID) {
					t.Fatalf("error text = %#v, want message mentioning %s", res.Content[0], mcpui.UIExtensionID)
				}
				return
			}

			if res.IsError {
				t.Fatalf("CallTool() IsError = true, content = %#v", res.Content)
			}
			sc, ok := res.StructuredContent.(map[string]any)
			if !ok || sc["echo"] != tc.wantEcho {
				t.Fatalf("StructuredContent = %#v, want echo=%q", res.StructuredContent, tc.wantEcho)
			}
		})
	}
}

func TestAddUIResource(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	server := mcp.NewServer(&mcp.Implementation{Name: "res-server", Version: "0.1.0"}, nil)

	// Static validation errors.
	if err := mcpui.AddUIResource(nil, "ui://app/index.html", "nil", []byte("<html/>"), mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResource(nil server) = nil, want error")
	}
	if err := mcpui.AddUIResource(server, "https://bad", "bad", []byte("<html/>"), mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResource(non-ui URI) = nil, want error")
	}
	if err := mcpui.AddUIResource(server, "ui://app/index.html", "empty", nil, mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResource(empty html) = nil, want error")
	}
	oversized := make([]byte, mcpui.MaxHTMLBytes+1)
	if err := mcpui.AddUIResource(server, "ui://app/index.html", "big", oversized, mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResource(oversized html) = nil, want error")
	}

	// Register static resource.
	if err := mcpui.AddUIResource(
		server,
		"ui://app/static.html",
		"Static App",
		[]byte("<!doctype html><h1>static</h1>"),
		mcpui.ResourceMetaOptions{PrefersBorder: boolPtr(false)},
	); err != nil {
		t.Fatalf("AddUIResource() error = %v", err)
	}

	t1, t2 := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, t1, nil)
	if err != nil {
		t.Fatalf("server.Connect() error = %v", err)
	}
	defer ss.Close()

	client := mcp.NewClient(&mcp.Implementation{Name: "res-client", Version: "0.1.0"}, nil)
	cs, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatalf("client.Connect() error = %v", err)
	}
	defer cs.Close()

	staticRes, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: "ui://app/static.html"})
	if err != nil {
		t.Fatalf("ReadResource(static) error = %v", err)
	}
	if len(staticRes.Contents) != 1 || staticRes.Contents[0].MIMEType != mcpui.AppResourceMIME || staticRes.Contents[0].Text != "<!doctype html><h1>static</h1>" {
		t.Fatalf("ReadResource(static) = %#v", staticRes.Contents)
	}
}

func TestAddUIResourceFunc(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	server := mcp.NewServer(&mcp.Implementation{Name: "dyn-server", Version: "0.1.0"}, nil)

	// Registration validation errors.
	noop := func(context.Context) ([]byte, error) { return []byte("<html/>"), nil }
	if err := mcpui.AddUIResourceFunc(nil, "ui://app/dyn.html", "nil-srv", noop, mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResourceFunc(nil server) = nil, want error")
	}
	if err := mcpui.AddUIResourceFunc(server, "ui://app/dyn.html", "nil-load", nil, mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResourceFunc(nil loader) = nil, want error")
	}
	if err := mcpui.AddUIResourceFunc(server, "https://bad/dyn.html", "bad-uri", noop, mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResourceFunc(non-ui URI) = nil, want error")
	}
	if err := mcpui.AddUIResourceFunc(server, "ui://", "bare-uri", noop, mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResourceFunc(bare ui://) = nil, want error")
	}

	// Dynamic hot-reload resource: changes HTML between reads.
	var version atomic.Int32
	if err := mcpui.AddUIResourceFunc(
		server,
		"ui://app/hot.html",
		"Hot App",
		func(context.Context) ([]byte, error) {
			n := version.Add(1)
			if n == 1 {
				return []byte("<!doctype html><h1>v1</h1>"), nil
			}
			return []byte("<!doctype html><h1>v2</h1>"), nil
		},
		mcpui.ResourceMetaOptions{
			PrefersBorder: mcpui.Bool(false),
			Scrollable:    mcpui.Bool(true),
		},
	); err != nil {
		t.Fatalf("AddUIResourceFunc(hot) error = %v", err)
	}

	// Loader returning error.
	if err := mcpui.AddUIResourceFunc(
		server,
		"ui://app/err.html",
		"Err App",
		func(context.Context) ([]byte, error) { return nil, errors.New("disk read failed") },
		mcpui.ResourceMetaOptions{},
	); err != nil {
		t.Fatalf("AddUIResourceFunc(err) error = %v", err)
	}

	// Loader returning empty bytes.
	if err := mcpui.AddUIResourceFunc(
		server,
		"ui://app/empty.html",
		"Empty App",
		func(context.Context) ([]byte, error) { return nil, nil },
		mcpui.ResourceMetaOptions{},
	); err != nil {
		t.Fatalf("AddUIResourceFunc(empty) error = %v", err)
	}

	// Loader returning oversized bytes.
	if err := mcpui.AddUIResourceFunc(
		server,
		"ui://app/oversized.html",
		"Big App",
		func(context.Context) ([]byte, error) { return make([]byte, mcpui.MaxHTMLBytes+1), nil },
		mcpui.ResourceMetaOptions{},
	); err != nil {
		t.Fatalf("AddUIResourceFunc(oversized) error = %v", err)
	}

	t1, t2 := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, t1, nil)
	if err != nil {
		t.Fatalf("server.Connect() error = %v", err)
	}
	defer ss.Close()

	client := mcp.NewClient(&mcp.Implementation{Name: "dyn-client", Version: "0.1.0"}, nil)
	cs, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatalf("client.Connect() error = %v", err)
	}
	defer cs.Close()

	// Verify hot-reload returns updated HTML on second read.
	first, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: "ui://app/hot.html"})
	if err != nil {
		t.Fatalf("ReadResource(hot #1) error = %v", err)
	}
	if len(first.Contents) != 1 || first.Contents[0].MIMEType != mcpui.AppResourceMIME || first.Contents[0].Text != "<!doctype html><h1>v1</h1>" {
		t.Fatalf("ReadResource(hot #1) = %#v", first.Contents)
	}
	uiMeta, ok := first.Contents[0].Meta["ui"].(map[string]any)
	if !ok || uiMeta["prefersBorder"] != false {
		t.Fatalf("ReadResource(hot #1) Meta = %#v", first.Contents[0].Meta)
	}

	second, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: "ui://app/hot.html"})
	if err != nil {
		t.Fatalf("ReadResource(hot #2) error = %v", err)
	}
	if len(second.Contents) != 1 || second.Contents[0].Text != "<!doctype html><h1>v2</h1>" {
		t.Fatalf("ReadResource(hot #2) = %#v, want v2", second.Contents)
	}

	// Verify error, empty, and oversized read paths fail fast.
	for _, uri := range []string{"ui://app/err.html", "ui://app/empty.html", "ui://app/oversized.html"} {
		if _, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri}); err == nil {
			t.Errorf("ReadResource(%q) = nil error, want error", uri)
		}
	}
}

func TestValidateWorkspaceBinding(t *testing.T) {
	t.Parallel()

	dataDir := t.TempDir()
	workspaceDir := t.TempDir()
	scratchRoot := filepath.Join(dataDir, "scratch")
	sessionDir := filepath.Join(scratchRoot, "fkIGqt_abc123")
	siblingDir := filepath.Join(dataDir, "scratch-other")

	if err := os.MkdirAll(filepath.Join(sessionDir, "nested"), 0o700); err != nil {
		t.Fatalf("mkdir sessionDir: %v", err)
	}
	if err := os.MkdirAll(siblingDir, 0o700); err != nil {
		t.Fatalf("mkdir siblingDir: %v", err)
	}

	for _, bad := range []string{
		scratchRoot,
		sessionDir,
		filepath.Join(sessionDir, "nested"),
		filepath.Join(scratchRoot, "nonexistent", "leaf"),
	} {
		if err := mcpui.ValidateWorkspaceBinding(bad, scratchRoot); !errors.Is(err, bind.ErrScratchWorkspace) {
			t.Errorf("ValidateWorkspaceBinding(%q, %q) = %v, want bind.ErrScratchWorkspace", bad, scratchRoot, err)
		}
	}

	if err := mcpui.ValidateWorkspaceBinding("", scratchRoot); err == nil {
		t.Error("ValidateWorkspaceBinding(\"\") = nil, want error")
	}

	for _, okDir := range []string{workspaceDir, siblingDir} {
		if err := mcpui.ValidateWorkspaceBinding(okDir, scratchRoot); err != nil {
			t.Errorf("ValidateWorkspaceBinding(%q, %q) = %v, want nil", okDir, scratchRoot, err)
		}
	}

	if runtime.GOOS != "windows" {
		linkDir := filepath.Join(workspaceDir, "scratch-link")
		if err := os.Symlink(sessionDir, linkDir); err != nil {
			t.Fatalf("symlink: %v", err)
		}
		if err := mcpui.ValidateWorkspaceBinding(linkDir, scratchRoot); !errors.Is(err, bind.ErrScratchWorkspace) {
			t.Errorf("ValidateWorkspaceBinding(symlink) = %v, want bind.ErrScratchWorkspace", err)
		}
	}
}

func TestAppVisibilityAndPayloadBoundaries(t *testing.T) {
	t.Parallel()

	// Nil-safe capability checks.
	if mcpui.HasUICapability(nil) {
		t.Fatal("HasUICapability(nil) = true, want false")
	}
	if mcpui.HasUICapability(&mcp.CallToolRequest{}) {
		t.Fatal("HasUICapability(empty req) = true, want false")
	}

	// Exact MaxToolResultBytes (1 MiB) JSON payload must succeed; +1 byte must fail fast.
	// JSON string `"` + payload + `"` has encoded length len(payload) + 2.
	exactPayload := strings.Repeat("x", mcpui.MaxToolResultBytes-2)
	if _, _, err := mcpui.StructuredResult("ok", exactPayload); err != nil {
		t.Fatalf("StructuredResult(exact 1 MiB) = %v, want nil", err)
	}
	if _, _, err := mcpui.StructuredResult("too-big", exactPayload+"x"); err == nil {
		t.Fatal("StructuredResult(1 MiB + 1) = nil, want error")
	}

	// AddAppTool preserves existing visibility variants and appends "app" without mutating caller slices.
	ctx := context.Background()
	server := mcp.NewServer(&mcp.Implementation{Name: "vis-server", Version: "0.1.0"}, nil)

	callerVis := []string{"model"}
	cases := []struct {
		name string
		meta mcp.Meta
		want []any
	}{
		{
			name: "string_slice_appends_app",
			meta: mcp.Meta{"ui": map[string]any{"visibility": callerVis}},
			want: []any{"model", "app"},
		},
		{
			name: "string_slice_empty_defaults_to_app",
			meta: mcp.Meta{"ui": map[string]any{"visibility": []string{}}},
			want: []any{"app"},
		},
		{
			name: "string_slice_with_app_preserved",
			meta: mcp.Meta{"ui": map[string]any{"visibility": []string{"app", "model"}}},
			want: []any{"app", "model"},
		},
		{
			name: "any_slice_appends_app",
			meta: mcp.Meta{"ui": map[string]any{"visibility": []any{"model"}}},
			want: []any{"model", "app"},
		},
		{
			name: "any_slice_with_app_not_duplicated",
			meta: mcp.Meta{"ui": map[string]any{"visibility": []any{"app"}}},
			want: []any{"app"},
		},
		{
			name: "invalid_visibility_type_defaults_to_app",
			meta: mcp.Meta{"ui": map[string]any{"visibility": 42}},
			want: []any{"app"},
		},
	}

	for _, tc := range cases {
		mcpui.AddAppTool(server, &mcp.Tool{
			Name:        tc.name,
			Description: tc.name,
			Meta:        tc.meta,
		}, func(_ context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, struct{}, error) {
			return mcpui.StructuredResult("ok", struct{}{})
		})
	}
	if !reflect.DeepEqual(callerVis, []string{"model"}) {
		t.Fatalf("caller visibility slice mutated to %#v", callerVis)
	}

	// Verify exact MaxHTMLBytes succeeds on AddUIResource while +1 fails.
	if err := mcpui.AddUIResource(server, "ui://vis/exact.html", "Exact", make([]byte, mcpui.MaxHTMLBytes), mcpui.ResourceMetaOptions{}); err != nil {
		t.Fatalf("AddUIResource(exact MaxHTMLBytes) = %v, want nil", err)
	}
	if err := mcpui.AddUIResource(server, "ui://vis/over.html", "Over", make([]byte, mcpui.MaxHTMLBytes+1), mcpui.ResourceMetaOptions{}); err == nil {
		t.Fatal("AddUIResource(MaxHTMLBytes+1) = nil, want error")
	}

	t1, t2 := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, t1, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ss.Close()
	client := mcp.NewClient(&mcp.Implementation{Name: "vis-client", Version: "0.1.0"}, nil)
	cs, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()

	listRes, err := cs.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	byName := make(map[string]*mcp.Tool, len(listRes.Tools))
	for _, tool := range listRes.Tools {
		byName[tool.Name] = tool
	}
	for _, tc := range cases {
		tool := byName[tc.name]
		if tool == nil {
			t.Fatalf("tool %q missing from ListTools", tc.name)
		}
		ui, ok := tool.Meta["ui"].(map[string]any)
		if !ok || !reflect.DeepEqual(ui["visibility"], tc.want) {
			t.Errorf("tool %q visibility = %#v, want %#v", tc.name, ui["visibility"], tc.want)
		}
	}
}
