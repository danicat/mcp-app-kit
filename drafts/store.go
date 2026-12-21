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

// Package drafts implements the workspace-scoped unsaved draft storage
// convention for MCP Apps:
//
//   - Bound mode (workspace != ""): <workspace>/.<app>/drafts/
//     (gitignored, strictly confined to that workspace or linked Git worktree).
//   - Unbound mode (workspace == ""): <DataDir>/drafts/ (${PLUGIN_DATA}/drafts/,
//     isolated under user home and never touching any Git repository).
//
// Drafts never cross-contaminate between bound workspaces or between unbound
// and bound modes.
package drafts

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/danicat/mcp-app-kit/pathguard"
)

// Scope identifies which isolated draft tier a draft belongs to.
type Scope string

const (
	// ScopeUnbound stores drafts under <DataDir>/drafts/ (${PLUGIN_DATA}/drafts/).
	ScopeUnbound Scope = "unbound"

	// ScopeWorkspace stores drafts under <workspace>/.<app>/drafts/.
	ScopeWorkspace Scope = "workspace"

	// DefaultSubdir is the canonical drafts subdirectory name in both tiers.
	DefaultSubdir = "drafts"
)

// ErrNotFound is returned when a requested draft does not exist in the active scope.
var ErrNotFound = errors.New("drafts: draft not found")

// Options configures a workspace-scoped draft Store.
type Options struct {
	// AppName identifies the dot-directory under a bound workspace
	// (.<AppName>/drafts/). Must match [a-z0-9][a-z0-9_-]*.
	AppName string

	// DataDir is the writable user-wide plugin data directory (${PLUGIN_DATA})
	// where unbound drafts (<DataDir>/drafts/) are stored.
	DataDir string

	// PluginRoot is the optional read-only plugin install root. Writes resolving
	// inside PluginRoot are refused via pathguard.
	PluginRoot string

	// Guard optionally supplies a custom pathguard.Guard. When nil, a default
	// Guard configured with PluginRoot is created.
	Guard *pathguard.Guard
}

// DraftMeta describes a single stored draft file.
type DraftMeta struct {
	Name      string    `json:"name"`
	Scope     Scope     `json:"scope"`
	Path      string    `json:"path"`
	Size      int64     `json:"size"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Store manages concurrency-safe, workspace-isolated unsaved drafts.
type Store struct {
	mu         sync.Mutex
	appName    string
	unboundDir string
	guard      *pathguard.Guard
}

// NewStore validates opts and initializes a workspace-scoped draft Store.
func NewStore(opts Options) (*Store, error) {
	appName := strings.TrimSpace(opts.AppName)
	if err := validateAppName(appName); err != nil {
		return nil, err
	}
	dataDir := strings.TrimSpace(opts.DataDir)
	if dataDir == "" {
		return nil, errors.New("drafts: DataDir must not be empty")
	}
	if strings.ContainsRune(dataDir, 0) {
		return nil, errors.New("drafts: DataDir contains null byte")
	}

	absDataDir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("drafts: resolve DataDir %q: %w", dataDir, err)
	}

	guard := opts.Guard
	if guard == nil {
		guard, err = pathguard.New(pathguard.Config{
			PluginRoot: strings.TrimSpace(opts.PluginRoot),
		})
		if err != nil {
			return nil, fmt.Errorf("drafts: initialize pathguard: %w", err)
		}
	}

	unboundDir := filepath.Join(absDataDir, DefaultSubdir)
	if err := guard.AssertNotPluginRoot(unboundDir); err != nil {
		return nil, fmt.Errorf("drafts: unbound drafts dir inside plugin root: %w", err)
	}

	return &Store{
		appName:    appName,
		unboundDir: unboundDir,
		guard:      guard,
	}, nil
}

// Dir returns the confined drafts directory and Scope for the given workspace:
//   - workspace == "": (<DataDir>/drafts, ScopeUnbound, nil)
//   - workspace != "": (<workspace>/.<app>/drafts, ScopeWorkspace, nil)
func (s *Store) Dir(workspace string) (string, Scope, error) {
	ws := strings.TrimSpace(workspace)
	if ws == "" {
		if err := s.guard.AssertNotPluginRoot(s.unboundDir); err != nil {
			return "", ScopeUnbound, fmt.Errorf("drafts: unbound drafts dir inside plugin root: %w", err)
		}
		return s.unboundDir, ScopeUnbound, nil
	}
	rel := filepath.Join("."+s.appName, DefaultSubdir)
	resolved, err := s.guard.ResolveWrite(ws, rel)
	if err != nil {
		return "", ScopeWorkspace, fmt.Errorf("drafts: resolve workspace drafts dir: %w", err)
	}
	return resolved, ScopeWorkspace, nil
}

// Save atomically writes an unsaved draft strictly inside the directory for
// workspace (bound workspace or unbound home drafts).
func (s *Store) Save(workspace, name string, data []byte) (DraftMeta, error) {
	cleanName, err := validateDraftName(name)
	if err != nil {
		return DraftMeta{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	dir, scope, err := s.Dir(workspace)
	if err != nil {
		return DraftMeta{}, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return DraftMeta{}, fmt.Errorf("drafts: create drafts dir %q: %w", dir, err)
	}

	target, err := s.guard.ResolveWrite(dir, cleanName)
	if err != nil {
		return DraftMeta{}, fmt.Errorf("drafts: resolve draft target %q: %w", cleanName, err)
	}
	if err := pathguard.WriteFileAtomic(target, data, 0o600); err != nil {
		return DraftMeta{}, fmt.Errorf("drafts: write draft %q: %w", cleanName, err)
	}

	info, err := os.Stat(target)
	if err != nil {
		return DraftMeta{}, fmt.Errorf("drafts: stat saved draft %q: %w", cleanName, err)
	}

	return DraftMeta{
		Name:      cleanName,
		Scope:     scope,
		Path:      target,
		Size:      info.Size(),
		UpdatedAt: info.ModTime().UTC(),
	}, nil
}

// Load reads a draft strictly from the directory for workspace using
// kernel-enforced os.Root confinement. Returns ErrNotFound when missing.
func (s *Store) Load(workspace, name string) ([]byte, DraftMeta, error) {
	cleanName, err := validateDraftName(name)
	if err != nil {
		return nil, DraftMeta{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	dir, scope, err := s.Dir(workspace)
	if err != nil {
		return nil, DraftMeta{}, err
	}

	root, err := s.guard.OpenRoot(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, DraftMeta{}, ErrNotFound
		}
		return nil, DraftMeta{}, fmt.Errorf("drafts: open drafts dir: %w", err)
	}
	defer root.Close()

	data, err := root.ReadFile(filepath.FromSlash(cleanName))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, DraftMeta{}, ErrNotFound
		}
		return nil, DraftMeta{}, fmt.Errorf("drafts: read draft %q: %w", cleanName, err)
	}

	info, err := root.Stat(filepath.FromSlash(cleanName))
	if err != nil {
		return nil, DraftMeta{}, fmt.Errorf("drafts: stat draft %q: %w", cleanName, err)
	}

	resolvedPath := filepath.Join(dir, filepath.FromSlash(cleanName))
	return data, DraftMeta{
		Name:      cleanName,
		Scope:     scope,
		Path:      resolvedPath,
		Size:      info.Size(),
		UpdatedAt: info.ModTime().UTC(),
	}, nil
}

// List returns all drafts stored strictly for workspace, sorted newest-first
// (tie-breaking lexicographically by Name). Missing directories return an empty
// slice without error.
func (s *Store) List(workspace string) ([]DraftMeta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	dir, scope, err := s.Dir(workspace)
	if err != nil {
		return nil, err
	}
	return s.listLocked(dir, scope)
}

// Latest returns the most recently updated draft in the active scope, or
// (zero, false, nil) when no drafts exist for that scope.
func (s *Store) Latest(workspace string) (DraftMeta, bool, error) {
	items, err := s.List(workspace)
	if err != nil {
		return DraftMeta{}, false, err
	}
	if len(items) == 0 {
		return DraftMeta{}, false, nil
	}
	return items[0], true, nil
}

// Delete removes a single draft strictly inside the directory for workspace.
// Deleting a non-existent draft returns ErrNotFound.
func (s *Store) Delete(workspace, name string) error {
	cleanName, err := validateDraftName(name)
	if err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	dir, _, err := s.Dir(workspace)
	if err != nil {
		return err
	}

	root, err := s.guard.OpenRoot(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return ErrNotFound
		}
		return fmt.Errorf("drafts: open drafts dir: %w", err)
	}
	defer root.Close()

	if err := root.Remove(filepath.FromSlash(cleanName)); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return ErrNotFound
		}
		return fmt.Errorf("drafts: delete draft %q: %w", cleanName, err)
	}
	return nil
}

// Clear deletes all draft files stored for workspace without touching any other
// workspace or mode.
func (s *Store) Clear(workspace string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	dir, _, err := s.Dir(workspace)
	if err != nil {
		return err
	}
	if _, err := os.Stat(dir); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("drafts: stat drafts dir: %w", err)
	}

	root, err := s.guard.OpenRoot(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("drafts: open drafts dir: %w", err)
	}
	defer root.Close()

	entries, err := os.ReadDir(dir)
	if err != nil {
		return fmt.Errorf("drafts: read drafts dir: %w", err)
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		if err := root.Remove(entry.Name()); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("drafts: remove draft %q: %w", entry.Name(), err)
		}
	}
	return nil
}

func (s *Store) listLocked(dir string, scope Scope) ([]DraftMeta, error) {
	if _, err := os.Stat(dir); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return []DraftMeta{}, nil
		}
		return nil, fmt.Errorf("drafts: stat drafts dir: %w", err)
	}

	out := []DraftMeta{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		// Skip internal atomic temp files if any are transiently present.
		if strings.HasPrefix(d.Name(), ".") && strings.Contains(d.Name(), ".tmp-") {
			return nil
		}
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		out = append(out, DraftMeta{
			Name:      filepath.ToSlash(rel),
			Scope:     scope,
			Path:      p,
			Size:      info.Size(),
			UpdatedAt: info.ModTime().UTC(),
		})
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("drafts: list drafts in %q: %w", dir, err)
	}

	sort.Slice(out, func(i, j int) bool {
		if !out[i].UpdatedAt.Equal(out[j].UpdatedAt) {
			return out[i].UpdatedAt.After(out[j].UpdatedAt)
		}
		return out[i].Name < out[j].Name
	})

	return out, nil
}

func validateAppName(name string) error {
	if name == "" {
		return errors.New("drafts: AppName must not be empty")
	}
	if len(name) > 64 {
		return fmt.Errorf("drafts: AppName %q exceeds 64 characters", name)
	}
	for i := range len(name) {
		c := name[i]
		isLower := c >= 'a' && c <= 'z'
		isDigit := c >= '0' && c <= '9'
		if i == 0 {
			if !isLower && !isDigit {
				return fmt.Errorf("drafts: AppName %q must start with [a-z0-9]", name)
			}
			continue
		}
		if !isLower && !isDigit && c != '-' && c != '_' {
			return fmt.Errorf("drafts: AppName %q contains invalid character %q (allowed: [a-z0-9_-])", name, c)
		}
	}
	return nil
}

func validateDraftName(name string) (string, error) {
	if name == "" {
		return "", errors.New("drafts: draft name must not be empty")
	}
	if strings.ContainsRune(name, 0) {
		return "", errors.New("drafts: draft name contains null byte")
	}
	norm := strings.ReplaceAll(strings.TrimSpace(name), "\\", "/")
	if norm == "" || norm == "." || norm == ".." || strings.HasPrefix(norm, "/") {
		return "", fmt.Errorf("drafts: invalid draft name %q", name)
	}
	cleaned := path.Clean(norm)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return "", fmt.Errorf("drafts: draft name %q escapes drafts directory", name)
	}
	if !filepath.IsLocal(filepath.FromSlash(cleaned)) {
		return "", fmt.Errorf("drafts: draft name %q is not local", name)
	}
	return cleaned, nil
}
