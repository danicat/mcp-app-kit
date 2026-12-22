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

import "github.com/danicat/mcp-app-kit/bind"

// ValidateWorkspaceBinding verifies that workspaceDir is a non-empty, valid
// workspace path that does not resolve to or inside scratchRoot. MCP tool
// handlers should call this before binding a workspace so ephemeral scratch
// directories are rejected mechanically with an error wrapping
// bind.ErrScratchWorkspace.
func ValidateWorkspaceBinding(workspaceDir string, scratchRoot string) error {
	return bind.ValidateWorkspacePath(workspaceDir, scratchRoot)
}
