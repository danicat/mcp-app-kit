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

package mcpui

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// AddAppTool registers a typed tool that is visible to the app iframe and gated
// on the client advertising the MCP Apps UI extension.
//
// It clones tool metadata so the caller's Tool value is never mutated, ensures
// _meta["ui"]["visibility"] includes "app" (defaulting to []string{"app"} when
// unset), and wraps h so calls from clients without UI capability receive an
// actionable tool error result instead of running h.
func AddAppTool[In, Out any](s *mcp.Server, tool *mcp.Tool, h mcp.ToolHandlerFor[In, Out]) {
	toolCopy := *tool
	toolCopy.Meta = ensureAppVisibility(tool.Meta)

	wrapped := func(ctx context.Context, req *mcp.CallToolRequest, input In) (*mcp.CallToolResult, Out, error) {
		var zero Out
		if !HasUICapability(req) {
			return ErrorResult(
				"tool %q requires MCP Apps UI capability (%s); call from an MCP Apps host",
				toolCopy.Name,
				UIExtensionID,
			), zero, nil
		}
		return h(ctx, req, input)
	}

	mcp.AddTool(s, &toolCopy, wrapped)
}

func ensureAppVisibility(orig mcp.Meta) mcp.Meta {
	meta := mcp.Meta{}
	maps.Copy(meta, orig)

	var ui map[string]any
	if existing, ok := meta["ui"].(map[string]any); ok && existing != nil {
		ui = maps.Clone(existing)
	} else {
		ui = map[string]any{}
	}

	switch vis := ui["visibility"].(type) {
	case nil:
		ui["visibility"] = []string{"app"}
	case []string:
		if len(vis) == 0 {
			ui["visibility"] = []string{"app"}
		} else if !slices.Contains(vis, "app") {
			ui["visibility"] = append(slices.Clone(vis), "app")
		} else {
			ui["visibility"] = slices.Clone(vis)
		}
	case []any:
		out := make([]string, 0, len(vis)+1)
		hasApp := false
		for _, v := range vis {
			if s, ok := v.(string); ok {
				out = append(out, s)
				if s == "app" {
					hasApp = true
				}
			}
		}
		if !hasApp {
			out = append(out, "app")
		}
		ui["visibility"] = out
	default:
		ui["visibility"] = []string{"app"}
	}

	meta["ui"] = ui
	return meta
}

// AddUIResource validates and registers a static single-file HTML MCP App
// resource at uri.
func AddUIResource(s *mcp.Server, uri, name string, html []byte, opts ResourceMetaOptions) error {
	if s == nil {
		return errors.New("mcp server must not be nil")
	}
	if err := validateUIURI(uri); err != nil {
		return err
	}
	if len(html) == 0 {
		return fmt.Errorf("UI resource %q HTML must not be empty", uri)
	}
	if len(html) > MaxHTMLBytes {
		return fmt.Errorf("UI resource %q HTML size %d exceeds maximum %d bytes", uri, len(html), MaxHTMLBytes)
	}

	meta := ResourceMeta(opts)
	var contentMeta mcp.Meta
	if len(meta) > 0 {
		contentMeta = meta
	}
	htmlText := string(html)

	s.AddResource(&mcp.Resource{
		URI:      uri,
		Name:     name,
		MIMEType: AppResourceMIME,
		Size:     int64(len(html)),
		Meta:     contentMeta,
	}, func(_ context.Context, _ *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
		return &mcp.ReadResourceResult{
			Contents: []*mcp.ResourceContents{
				{
					URI:      uri,
					MIMEType: AppResourceMIME,
					Text:     htmlText,
					Meta:     contentMeta,
				},
			},
		}, nil
	})
	return nil
}

// AddUIResourceFunc validates and registers a dynamic single-file HTML MCP App
// resource at uri whose contents are loaded on each read by load.
func AddUIResourceFunc(
	s *mcp.Server,
	uri, name string,
	load func(context.Context) ([]byte, error),
	opts ResourceMetaOptions,
) error {
	if s == nil {
		return errors.New("mcp server must not be nil")
	}
	if load == nil {
		return errors.New("UI resource loader must not be nil")
	}
	if err := validateUIURI(uri); err != nil {
		return err
	}

	meta := ResourceMeta(opts)
	var contentMeta mcp.Meta
	if len(meta) > 0 {
		contentMeta = meta
	}

	s.AddResource(&mcp.Resource{
		URI:      uri,
		Name:     name,
		MIMEType: AppResourceMIME,
		Meta:     contentMeta,
	}, func(ctx context.Context, _ *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
		html, err := load(ctx)
		if err != nil {
			return nil, fmt.Errorf("load UI resource %q: %w", uri, err)
		}
		if len(html) == 0 {
			return nil, fmt.Errorf("UI resource %q HTML must not be empty", uri)
		}
		if len(html) > MaxHTMLBytes {
			return nil, fmt.Errorf("UI resource %q HTML size %d exceeds maximum %d bytes", uri, len(html), MaxHTMLBytes)
		}
		return &mcp.ReadResourceResult{
			Contents: []*mcp.ResourceContents{
				{
					URI:      uri,
					MIMEType: AppResourceMIME,
					Text:     string(html),
					Meta:     contentMeta,
				},
			},
		}, nil
	})
	return nil
}
