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
	"encoding/json"
	"fmt"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// MaxToolResultBytes is the maximum persisted serialized payload size for a
// CallToolResult structured output (1 MiB).
const MaxToolResultBytes = 1 << 20

// TextResult returns a CallToolResult containing a single plain-text content
// block.
func TextResult(text string) *mcp.CallToolResult {
	return &mcp.CallToolResult{
		Content: []mcp.Content{
			&mcp.TextContent{Text: text},
		},
	}
}

// ErrorResult returns a CallToolResult with IsError set and a formatted
// plain-text error message so models and CLI clients see an actionable reason.
func ErrorResult(format string, args ...any) *mcp.CallToolResult {
	return &mcp.CallToolResult{
		Content: []mcp.Content{
			&mcp.TextContent{Text: fmt.Sprintf(format, args...)},
		},
		IsError: true,
	}
}

// StructuredResult builds a CallToolResult carrying plainText for CLI and model
// parity while leaving StructuredContent unset so mcp.AddTool populates it from
// out. It fails fast if the JSON encoding of out exceeds MaxToolResultBytes.
func StructuredResult[Out any](plainText string, out Out) (*mcp.CallToolResult, Out, error) {
	var zero Out
	encoded, err := json.Marshal(out)
	if err != nil {
		return nil, zero, fmt.Errorf("marshal structured tool result: %w", err)
	}
	if len(encoded) > MaxToolResultBytes {
		return nil, zero, fmt.Errorf(
			"structured tool result size %d bytes exceeds host limit of %d bytes (1 MiB); fetch large payloads through an app-only tool using AppStructuredResult",
			len(encoded),
			MaxToolResultBytes,
		)
	}
	return TextResult(plainText), out, nil
}

// AppStructuredResult builds a CallToolResult carrying plainText for CLI parity
// while leaving StructuredContent unset so mcp.AddTool populates it from out.
// Unlike StructuredResult, it does not enforce the 1 MiB conversation-trajectory
// cap and is intended strictly for visibility:["app"] UI hydration tools
// registered with AddAppTool.
func AppStructuredResult[Out any](plainText string, out Out) (*mcp.CallToolResult, Out, error) {
	var zero Out
	if _, err := json.Marshal(out); err != nil {
		return nil, zero, fmt.Errorf("marshal app structured tool result: %w", err)
	}
	return TextResult(plainText), out, nil
}
