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
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	// AntigravityUIKey is the host-specific metadata namespace for entrypoints
	// and inline scroll behavior.
	AntigravityUIKey = "com.google.antigravity/ui"

	// AppResourceMIME is the media type required for interactive MCP App HTML
	// resources served over ui:// URIs.
	AppResourceMIME = "text/html;profile=mcp-app"

	// MaxHTMLBytes is the maximum allowed byte size for a single-file ui:// HTML
	// document (10 MiB).
	MaxHTMLBytes = 10 << 20
)

// Entrypoint declares a host UI surface entrypoint under
// _meta["com.google.antigravity/ui"].entrypoints.
type Entrypoint struct {
	Type                 string
	Title                string
	HideFloatingComposer bool
	Extensions           []string
}

// ToolMetaOptions configures MCP Apps metadata attached to a tool definition.
type ToolMetaOptions struct {
	ResourceURI string
	Visibility  []string
	Entrypoints []Entrypoint
}

// ToolMeta validates opts and builds canonical MCP Apps tool metadata under
// "ui" and "com.google.antigravity/ui", omitting empty sections.
func ToolMeta(opts ToolMetaOptions) (mcp.Meta, error) {
	if opts.ResourceURI != "" {
		if err := validateUIURI(opts.ResourceURI); err != nil {
			return nil, err
		}
	}

	if len(opts.Entrypoints) > 0 && opts.ResourceURI == "" {
		return nil, errors.New("entrypoints require a ui:// resource URI")
	}

	var hasFile, hasAuxPane bool
	eps := make([]map[string]any, 0, len(opts.Entrypoints))
	for _, ep := range opts.Entrypoints {
		switch ep.Type {
		case "global":
		case "aux_pane":
			hasAuxPane = true
		case "file":
			hasFile = true
		default:
			return nil, fmt.Errorf("unknown entrypoint type %q: allowed values are \"global\", \"aux_pane\", and \"file\"", ep.Type)
		}

		entry := map[string]any{
			"type": ep.Type,
		}
		if ep.Title != "" {
			entry["title"] = ep.Title
		}
		if ep.HideFloatingComposer {
			entry["hideFloatingComposer"] = true
		}
		if len(ep.Extensions) > 0 {
			entry["extensions"] = slices.Clone(ep.Extensions)
		}
		eps = append(eps, entry)
	}

	if hasFile && hasAuxPane {
		return nil, errors.New("cannot combine \"file\" and \"aux_pane\" entrypoints on the same tool; isolate file viewers on a separate tool")
	}

	meta := mcp.Meta{}
	ui := map[string]any{}
	if opts.ResourceURI != "" {
		ui["resourceUri"] = opts.ResourceURI
		meta["ui/resourceUri"] = opts.ResourceURI
	}
	if len(opts.Visibility) > 0 {
		ui["visibility"] = slices.Clone(opts.Visibility)
	}
	if len(ui) > 0 {
		meta["ui"] = ui
	}

	if len(eps) > 0 {
		meta[AntigravityUIKey] = map[string]any{
			"entrypoints": eps,
		}
	}

	return meta, nil
}

// CSPConfig lists explicit origin allowlists for an MCP App resource's Content
// Security Policy under _meta.ui.csp.
type CSPConfig struct {
	ConnectDomains  []string
	ResourceDomains []string
	FrameDomains    []string
	BaseURIDomains  []string
}

// Bool returns a pointer to v for populating optional boolean metadata fields
// such as ResourceMetaOptions.PrefersBorder and ResourceMetaOptions.Scrollable.
func Bool(v bool) *bool { return &v }

// ResourceMetaOptions configures MCP Apps metadata attached to a ui:// resource.
type ResourceMetaOptions struct {
	PrefersBorder *bool
	Scrollable    *bool
	CSP           *CSPConfig
}

// ResourceMeta builds canonical MCP Apps resource metadata under "ui" and
// "com.google.antigravity/ui", omitting empty sections.
func ResourceMeta(opts ResourceMetaOptions) mcp.Meta {
	meta := mcp.Meta{}
	ui := map[string]any{}

	if opts.PrefersBorder != nil {
		ui["prefersBorder"] = *opts.PrefersBorder
	}
	if opts.CSP != nil {
		csp := map[string]any{}
		if len(opts.CSP.ConnectDomains) > 0 {
			csp["connectDomains"] = slices.Clone(opts.CSP.ConnectDomains)
		}
		if len(opts.CSP.ResourceDomains) > 0 {
			csp["resourceDomains"] = slices.Clone(opts.CSP.ResourceDomains)
		}
		if len(opts.CSP.FrameDomains) > 0 {
			csp["frameDomains"] = slices.Clone(opts.CSP.FrameDomains)
		}
		if len(opts.CSP.BaseURIDomains) > 0 {
			csp["baseUriDomains"] = slices.Clone(opts.CSP.BaseURIDomains)
		}
		if len(csp) > 0 {
			ui["csp"] = csp
		}
	}
	if len(ui) > 0 {
		meta["ui"] = ui
	}

	if opts.Scrollable != nil {
		meta[AntigravityUIKey] = map[string]any{
			"scrollable": *opts.Scrollable,
		}
	}

	return meta
}

func validateUIURI(uri string) error {
	if !strings.HasPrefix(uri, "ui://") {
		return fmt.Errorf("invalid UI resource URI %q: must start with \"ui://\"", uri)
	}
	u, err := url.Parse(uri)
	if err != nil {
		return fmt.Errorf("invalid UI resource URI %q: %w", uri, err)
	}
	if u.Scheme != "ui" || (u.Host == "" && u.Path == "") {
		return fmt.Errorf("invalid UI resource URI %q: must include a host or path after \"ui://\"", uri)
	}
	return nil
}
