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
	"strings"

	"github.com/danicat/mcp-app-kit/scratch"
)

// ValidateWorkspacePath verifies that workspaceDir is a non-empty, valid
// workspace path that does not resolve to or inside scratchRoot. MCP tool
// handlers should call this before opening a workspace so ephemeral scratch
// directories are rejected mechanically with an error wrapping
// scratch.ErrScratchPath.
func ValidateWorkspacePath(workspaceDir string, scratchRoot string) error {
	if strings.TrimSpace(workspaceDir) == "" {
		return errors.New("mcpui: workspace directory must not be empty")
	}
	if strings.ContainsRune(workspaceDir, 0) {
		return errors.New("mcpui: workspace directory contains null byte")
	}
	if strings.ContainsRune(scratchRoot, 0) {
		return errors.New("mcpui: scratch root contains null byte")
	}
	if strings.TrimSpace(scratchRoot) == "" {
		return nil
	}
	if scratch.IsPathUnderRoot(scratchRoot, workspaceDir) {
		return fmt.Errorf("%w: %q cannot be used as a workspace directory (inside %q)", scratch.ErrScratchPath, workspaceDir, scratchRoot)
	}
	return nil
}
