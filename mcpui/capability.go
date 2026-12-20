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

// Package mcpui provides helpers for building MCP Apps servers on top of the
// official Model Context Protocol Go SDK.
package mcpui

import "github.com/modelcontextprotocol/go-sdk/mcp"

// UIExtensionID is the MCP Apps extension capability identifier advertised by
// hosts that render interactive ui:// views.
const UIExtensionID = "io.modelcontextprotocol/ui"

// HasUICapability reports whether the client that issued req advertised the
// MCP Apps UI extension in either Capabilities.Extensions or
// Capabilities.Experimental during initialization.
func HasUICapability(req *mcp.CallToolRequest) bool {
	if req == nil || req.Session == nil {
		return false
	}
	params := req.Session.InitializeParams()
	if params == nil || params.Capabilities == nil {
		return false
	}
	if _, ok := params.Capabilities.Extensions[UIExtensionID]; ok {
		return true
	}
	if _, ok := params.Capabilities.Experimental[UIExtensionID]; ok {
		return true
	}
	return false
}
