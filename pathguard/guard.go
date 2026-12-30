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

// Package pathguard enforces workspace path boundaries, credential and OS
// denylists, plugin-root write protection, and atomic file writes.
package pathguard

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const maxSymlinkHops = 40

// canonicalizeExistingPath normalizes an existing path through OS-native
// symlink and Windows 8.3 long-path resolution. Overridden only in unit tests.
var canonicalizeExistingPath = filepath.EvalSymlinks

// ErrOutsideRoot is returned when a resolved path escapes its allowed root
// directories.
var ErrOutsideRoot = errors.New("pathguard: path is outside allowed roots")

// Config controls how a Guard validates workspace roots and relative paths.
type Config struct {
	// ExtraAllowedRoots restricts validated root directories to these roots.
	// When empty, any non-denied existing directory may be used as a root.
	ExtraAllowedRoots []string

	// DenyPatterns overrides DefaultDenyPatterns when non-empty.
	DenyPatterns []string

	// PluginRoot marks the plugin installation directory as read-only for
	// ResolveWrite and AssertNotPluginRoot. When empty, PLUGIN_ROOT from the
	// environment is used.
	PluginRoot string
}

// Guard validates directory roots, local relative paths, and write targets.
type Guard struct {
	denyRules    []denyRule
	allowedRoots []string
	pluginRoot   string
}

// New validates cfg and constructs a Guard.
func New(cfg Config) (*Guard, error) {
	patterns := cfg.DenyPatterns
	if len(patterns) == 0 {
		patterns = DefaultDenyPatterns()
	}
	denyRules, err := compileDenyPatterns(patterns)
	if err != nil {
		return nil, err
	}

	var allowedRoots []string
	for _, root := range cfg.ExtraAllowedRoots {
		if strings.TrimSpace(root) == "" {
			return nil, errors.New("pathguard: extra allowed root must not be empty")
		}
		if strings.ContainsRune(root, 0) {
			return nil, fmt.Errorf("pathguard: extra allowed root %q contains null byte", root)
		}
		if !filepath.IsAbs(root) {
			return nil, fmt.Errorf("pathguard: extra allowed root %q must be an absolute path", root)
		}
		resolved, err := evalDeepest(root)
		if err != nil {
			return nil, fmt.Errorf("pathguard: resolve extra allowed root %q: %w", root, err)
		}
		allowedRoots = append(allowedRoots, resolved)
	}

	pluginRoot := cfg.PluginRoot
	if pluginRoot == "" {
		pluginRoot = os.Getenv("PLUGIN_ROOT")
	}
	if pluginRoot != "" {
		if strings.ContainsRune(pluginRoot, 0) {
			return nil, errors.New("pathguard: plugin root contains null byte")
		}
		resolvedPluginRoot, err := evalDeepest(pluginRoot)
		if err != nil {
			return nil, fmt.Errorf("pathguard: resolve plugin root %q: %w", pluginRoot, err)
		}
		pluginRoot = resolvedPluginRoot
	}

	return &Guard{
		denyRules:    denyRules,
		allowedRoots: allowedRoots,
		pluginRoot:   pluginRoot,
	}, nil
}

// ResolveRoot validates dir, resolves symlinks, enforces the denylist and
// ExtraAllowedRoots (when configured), verifies that dir exists and is a
// directory, and returns the canonical absolute root path.
func (g *Guard) ResolveRoot(dir string) (string, error) {
	if g == nil {
		return "", errors.New("pathguard: guard is nil")
	}
	if dir == "" {
		return "", errors.New("pathguard: root directory must not be empty")
	}
	if strings.ContainsRune(dir, 0) {
		return "", errors.New("pathguard: root directory contains null byte")
	}
	if hasParentTraversal(dir) {
		return "", fmt.Errorf("pathguard: root directory %q contains parent traversal", dir)
	}
	if err := g.checkDenied(dir); err != nil {
		return "", err
	}

	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", fmt.Errorf("pathguard: absolute path for %q: %w", dir, err)
	}
	if err := g.checkDenied(abs); err != nil {
		return "", err
	}

	resolved, err := evalDeepest(abs)
	if err != nil {
		return "", fmt.Errorf("pathguard: resolve root %q: %w", dir, err)
	}

	info, err := os.Stat(resolved)
	if err != nil {
		return "", fmt.Errorf("pathguard: stat root %q: %w", dir, err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("pathguard: root %q is not a directory", dir)
	}
	if err := g.checkDenied(resolved); err != nil {
		return "", err
	}

	if len(g.allowedRoots) > 0 {
		allowed := false
		for _, root := range g.allowedRoots {
			if isWithin(root, resolved) {
				allowed = true
				break
			}
		}
		if !allowed {
			return "", fmt.Errorf("pathguard: root %q is outside allowed roots", dir)
		}
	}
	return resolved, nil
}

// OpenRoot validates an absolute dir without parent traversal and returns a
// kernel-enforced os.Root scoped to it.
func (g *Guard) OpenRoot(dir string) (*os.Root, error) {
	if g == nil {
		return nil, errors.New("pathguard: guard is nil")
	}
	if dir == "" {
		return nil, errors.New("pathguard: root directory must not be empty")
	}
	if strings.ContainsRune(dir, 0) {
		return nil, errors.New("pathguard: root directory contains null byte")
	}
	if !filepath.IsAbs(dir) {
		return nil, fmt.Errorf("pathguard: root directory %q must be an absolute path", dir)
	}
	if hasParentTraversal(dir) {
		return nil, fmt.Errorf("pathguard: root directory %q contains parent traversal", dir)
	}
	resolved, err := g.ResolveRoot(dir)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(resolved)
	if err != nil {
		return nil, fmt.Errorf("pathguard: open root %q: %w", dir, err)
	}
	return root, nil
}

// EnsureConfined resolves roots and absTarget using left-to-right symlink
// resolution and returns nil iff absTarget resolves equal to or inside at least
// one resolved root.
func EnsureConfined(roots []string, absTarget string) error {
	if len(roots) == 0 {
		return errors.New("pathguard: roots must not be empty")
	}
	if absTarget == "" {
		return errors.New("pathguard: target path must not be empty")
	}
	if strings.ContainsRune(absTarget, 0) {
		return errors.New("pathguard: target path contains null byte")
	}
	if !filepath.IsAbs(absTarget) {
		return fmt.Errorf("pathguard: target path %q must be an absolute path", absTarget)
	}

	resolvedRoots := make([]string, 0, len(roots))
	for _, r := range roots {
		if strings.TrimSpace(r) == "" {
			return errors.New("pathguard: root must not be empty")
		}
		if strings.ContainsRune(r, 0) {
			return fmt.Errorf("pathguard: root %q contains null byte", r)
		}
		rr, err := evalDeepest(r)
		if err != nil {
			return fmt.Errorf("pathguard: resolve root %q: %w", r, err)
		}
		resolvedRoots = append(resolvedRoots, rr)
	}

	resolvedTarget, err := evalDeepest(absTarget)
	if err != nil {
		return fmt.Errorf("pathguard: resolve target %q: %w", absTarget, err)
	}

	for _, rr := range resolvedRoots {
		if isWithin(rr, resolvedTarget) {
			return nil
		}
	}
	return fmt.Errorf("%w: target %q", ErrOutsideRoot, absTarget)
}

// ValidateLocal verifies that rel is a safe relative path without traversal,
// null bytes, Windows drive or device names, or denylisted segments.
func (g *Guard) ValidateLocal(rel string) error {
	if g == nil {
		return errors.New("pathguard: guard is nil")
	}
	if rel == "" {
		return errors.New("pathguard: path must not be empty")
	}
	if strings.ContainsRune(rel, 0) {
		return errors.New("pathguard: path contains null byte")
	}
	if !filepath.IsLocal(rel) {
		return fmt.Errorf("pathguard: path %q is not local", rel)
	}
	slashNorm := strings.ReplaceAll(rel, "\\", "/")
	if strings.HasPrefix(slashNorm, "/") || hasDrivePrefix(slashNorm) {
		return fmt.Errorf("pathguard: path %q is not local", rel)
	}
	if slashNorm != rel && !filepath.IsLocal(slashNorm) {
		return fmt.Errorf("pathguard: path %q is not local", rel)
	}
	for _, seg := range strings.Split(slashNorm, "/") {
		if seg == ".." {
			return fmt.Errorf("pathguard: path %q contains parent traversal", rel)
		}
		if isReservedWindowsDevice(seg) {
			return fmt.Errorf("pathguard: path %q contains reserved device name %q", rel, seg)
		}
	}
	if err := g.checkDenied(rel); err != nil {
		return err
	}
	return nil
}

// ResolveRead validates rootDir and rel, resolves symlinks (or the deepest
// existing ancestor), ensures the target stays inside rootDir, and re-checks
// the denylist on the resolved path.
func (g *Guard) ResolveRead(rootDir, rel string) (string, error) {
	resolvedRoot, err := g.ResolveRoot(rootDir)
	if err != nil {
		return "", err
	}
	if err := g.ValidateLocal(rel); err != nil {
		return "", err
	}

	joined := filepath.Join(resolvedRoot, filepath.FromSlash(strings.ReplaceAll(rel, "\\", "/")))
	resolvedTarget, err := evalDeepest(joined)
	if err != nil {
		return "", fmt.Errorf("pathguard: resolve target %q under %q: %w", rel, rootDir, err)
	}
	if !isWithin(resolvedRoot, resolvedTarget) {
		return "", fmt.Errorf("pathguard: path %q escapes root %q", rel, rootDir)
	}
	if err := g.checkDenied(resolvedTarget); err != nil {
		return "", err
	}
	return resolvedTarget, nil
}

// ResolveWrite validates rootDir and rel like ResolveRead and also enforces
// AssertNotPluginRoot on the resolved write target.
func (g *Guard) ResolveWrite(rootDir, rel string) (string, error) {
	resolved, err := g.ResolveRead(rootDir, rel)
	if err != nil {
		return "", err
	}
	if err := g.AssertNotPluginRoot(resolved); err != nil {
		return "", err
	}
	return resolved, nil
}

// ResolveHomeDir validates target as an existing directory strictly confined
// inside homeDir (defaulting to os.UserHomeDir() when homeDir is empty).
// Target may be:
//   - empty, ".", or "~" (resolving to homeDir itself),
//   - a relative path under homeDir (e.g. "projects/my-app"),
//   - a tilde path ("~/projects/my-app"), or
//   - an absolute path already contained within homeDir.
//
// Symlinks are canonicalized, escapes outside homeDir are rejected, the
// sensitive-path denylist (.ssh, .aws, .config/gcloud, etc.) is enforced, and
// target is verified to exist and be a directory.
func (g *Guard) ResolveHomeDir(homeDir, target string) (string, error) {
	resolvedHome, err := g.resolveHomeRoot(homeDir)
	if err != nil {
		return "", err
	}
	if strings.ContainsRune(target, 0) {
		return "", errors.New("pathguard: folder path contains null byte")
	}

	trimmed := strings.TrimSpace(target)
	normalized := strings.ReplaceAll(trimmed, "\\", "/")

	var candidate string
	switch {
	case trimmed == "" || normalized == "." || normalized == "~" || normalized == "~/":
		candidate = resolvedHome
	case strings.HasPrefix(normalized, "~/"):
		rel := strings.TrimPrefix(normalized, "~/")
		candidate = filepath.Join(resolvedHome, filepath.FromSlash(rel))
	case filepath.IsAbs(trimmed) || hasDrivePrefix(normalized):
		candidate = filepath.Clean(trimmed)
	default:
		candidate = filepath.Join(resolvedHome, filepath.FromSlash(normalized))
	}

	resolvedTarget, err := evalDeepest(candidate)
	if err != nil {
		return "", fmt.Errorf("pathguard: resolve folder %q under home: %w", target, err)
	}
	if !isWithin(resolvedHome, resolvedTarget) {
		return "", fmt.Errorf("%w: folder %q escapes home directory %q", ErrOutsideRoot, target, resolvedHome)
	}
	info, err := os.Stat(resolvedTarget)
	if err != nil {
		return "", fmt.Errorf("pathguard: stat folder %q: %w", target, err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("pathguard: path %q is not a directory", target)
	}
	if err := g.checkDenied(resolvedTarget); err != nil {
		return "", err
	}
	return resolvedTarget, nil
}

// ResolveStandaloneRead validates a standalone file path rooted under
// homeDir (defaulting to os.UserHomeDir() when homeDir is empty). Target may be:
//   - a relative path under homeDir (e.g. "Desktop/notes.md"),
//   - a tilde path ("~/Desktop/notes.md"), or
//   - an absolute path already contained within homeDir.
//
// Symlinks are canonicalized, escapes outside homeDir are rejected, and the
// full sensitive-path denylist (.ssh, .aws, .config/gcloud, etc.) is enforced.
func (g *Guard) ResolveStandaloneRead(homeDir, target string) (string, error) {
	resolvedHome, err := g.resolveHomeRoot(homeDir)
	if err != nil {
		return "", err
	}
	candidate, err := resolveTargetUnderHome(resolvedHome, target)
	if err != nil {
		return "", err
	}
	resolvedTarget, err := evalDeepest(candidate)
	if err != nil {
		return "", fmt.Errorf("pathguard: resolve standalone path %q under home: %w", target, err)
	}
	if !isWithin(resolvedHome, resolvedTarget) {
		return "", fmt.Errorf("pathguard: standalone path %q escapes home directory %q", target, resolvedHome)
	}
	if err := g.checkDenied(resolvedTarget); err != nil {
		return "", err
	}
	return resolvedTarget, nil
}

// ResolveStandaloneWrite validates an unbound standalone write target rooted
// under homeDir like ResolveStandaloneRead and also enforces AssertNotPluginRoot.
func (g *Guard) ResolveStandaloneWrite(homeDir, target string) (string, error) {
	resolved, err := g.ResolveStandaloneRead(homeDir, target)
	if err != nil {
		return "", err
	}
	if err := g.AssertNotPluginRoot(resolved); err != nil {
		return "", err
	}
	return resolved, nil
}

// ResolveModeRead resolves target strictly within workspace when workspace is
// non-empty (bound mode, preventing worktree cross-contamination), or rooted
// under homeDir (defaulting to os.UserHomeDir()) when workspace is empty
// (unbound standalone mode).
func (g *Guard) ResolveModeRead(workspace, homeDir, target string) (string, error) {
	if strings.TrimSpace(workspace) != "" {
		if isTildeHomePath(target) {
			return "", fmt.Errorf("pathguard: home-relative path %q is not allowed while bound to workspace %q", target, workspace)
		}
		return g.ResolveRead(workspace, target)
	}
	return g.ResolveStandaloneRead(homeDir, target)
}

// ResolveModeWrite resolves a write target strictly within workspace when
// workspace is non-empty (bound mode), or rooted under homeDir (defaulting to
// os.UserHomeDir()) when workspace is empty (unbound standalone mode), always
// enforcing AssertNotPluginRoot and the sensitive-path denylist.
func (g *Guard) ResolveModeWrite(workspace, homeDir, target string) (string, error) {
	if strings.TrimSpace(workspace) != "" {
		if isTildeHomePath(target) {
			return "", fmt.Errorf("pathguard: home-relative path %q is not allowed while bound to workspace %q", target, workspace)
		}
		return g.ResolveWrite(workspace, target)
	}
	return g.ResolveStandaloneWrite(homeDir, target)
}

func isTildeHomePath(target string) bool {
	norm := strings.ReplaceAll(strings.TrimSpace(target), "\\", "/")
	return norm == "~" || strings.HasPrefix(norm, "~/")
}

func (g *Guard) resolveHomeRoot(homeDir string) (string, error) {
	if g == nil {
		return "", errors.New("pathguard: guard is nil")
	}
	raw := strings.TrimSpace(homeDir)
	if raw == "" {
		detected, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("pathguard: determine user home directory: %w", err)
		}
		raw = detected
	}
	return g.ResolveRoot(raw)
}

func resolveTargetUnderHome(resolvedHome, target string) (string, error) {
	if target == "" {
		return "", errors.New("pathguard: standalone path must not be empty")
	}
	if strings.ContainsRune(target, 0) {
		return "", errors.New("pathguard: standalone path contains null byte")
	}

	normalized := strings.ReplaceAll(target, "\\", "/")
	if normalized == "~" {
		return "", errors.New("pathguard: standalone file path must point to a file inside home directory, not home root")
	}
	if strings.HasPrefix(normalized, "~/") {
		rel := strings.TrimPrefix(normalized, "~/")
		if rel == "" {
			return "", errors.New("pathguard: standalone file path must not be empty after ~/")
		}
		return filepath.Join(resolvedHome, filepath.FromSlash(rel)), nil
	}

	if filepath.IsAbs(target) || hasDrivePrefix(normalized) {
		return filepath.Clean(target), nil
	}
	return filepath.Join(resolvedHome, filepath.FromSlash(normalized)), nil
}

// AssertNotPluginRoot returns an error when PluginRoot is configured and path
// resolves equal to or inside PluginRoot.
func (g *Guard) AssertNotPluginRoot(path string) error {
	if g == nil {
		return errors.New("pathguard: guard is nil")
	}
	if g.pluginRoot == "" {
		return nil
	}
	if path == "" {
		return errors.New("pathguard: path must not be empty")
	}
	if strings.ContainsRune(path, 0) {
		return errors.New("pathguard: path contains null byte")
	}

	resolvedPluginRoot, err := evalDeepest(g.pluginRoot)
	if err != nil {
		return fmt.Errorf("pathguard: resolve plugin root %q: %w", g.pluginRoot, err)
	}
	resolvedTarget, err := evalDeepest(path)
	if err != nil {
		return fmt.Errorf("pathguard: resolve write target %q: %w", path, err)
	}
	if isWithin(resolvedPluginRoot, resolvedTarget) {
		return fmt.Errorf("pathguard: write target %q is inside plugin root %q", path, g.pluginRoot)
	}
	return nil
}

// evalDeepest resolves symlinks left-to-right on p or, when p does not exist,
// on its deepest existing ancestors. Dangling and relative symlinks are
// expanded in place before applying any subsequent ".." segments so symlink
// escapes into non-existent targets outside a root are always detected.
func evalDeepest(p string) (string, error) {
	return evalDeepestWithBudget(p, maxSymlinkHops)
}

func evalDeepestWithBudget(p string, budget int) (string, error) {
	if p == "" {
		return "", errors.New("path must not be empty")
	}

	var (
		curRoot string
		queue   []string
		err     error
	)
	if filepath.IsAbs(p) {
		curRoot, queue, err = splitAbsPath(p)
		if err != nil {
			return "", err
		}
	} else {
		wd, wdErr := os.Getwd()
		if wdErr != nil {
			return "", wdErr
		}
		curRoot, queue, err = splitAbsPath(wd)
		if err != nil {
			return "", err
		}
		queue = append(queue, splitRawComponents(p)...)
	}

	var resolved []string
	missingCount := 0

	for len(queue) > 0 {
		seg := queue[0]
		queue = queue[1:]

		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			if len(resolved) > 0 {
				resolved = resolved[:len(resolved)-1]
				if missingCount > 0 {
					missingCount--
				}
			}
			continue
		}

		if missingCount > 0 {
			resolved = append(resolved, seg)
			missingCount++
			continue
		}

		cand := buildPath(curRoot, resolved, seg)
		info, lerr := os.Lstat(cand)
		if lerr != nil {
			if errors.Is(lerr, fs.ErrNotExist) {
				resolved = append(resolved, seg)
				missingCount = 1
				continue
			}
			return "", lerr
		}

		if info.Mode()&os.ModeSymlink == 0 {
			resolved = append(resolved, seg)
			continue
		}

		budget--
		if budget < 0 {
			return "", fmt.Errorf("too many symlink levels resolving %q", p)
		}

		linkTarget, rerr := os.Readlink(cand)
		if rerr != nil {
			return "", rerr
		}

		var targetParts []string
		switch {
		case filepath.IsAbs(linkTarget):
			newRoot, parts, serr := splitAbsPath(linkTarget)
			if serr != nil {
				return "", serr
			}
			curRoot = newRoot
			resolved = nil
			missingCount = 0
			targetParts = parts
		case len(linkTarget) > 0 && os.IsPathSeparator(linkTarget[0]):
			// Rooted path without explicit volume (e.g. \foo on Windows).
			resolved = nil
			missingCount = 0
			targetParts = splitRawComponents(linkTarget)
		default:
			targetParts = splitRawComponents(linkTarget)
		}

		if len(targetParts) > 0 {
			next := make([]string, 0, len(targetParts)+len(queue))
			next = append(next, targetParts...)
			next = append(next, queue...)
			queue = next
		}
	}

	existingLen := len(resolved) - missingCount
	existingPath := buildPath(curRoot, resolved[:existingLen])
	canonicalExisting, cerr := canonicalizeExistingPath(existingPath)
	if cerr != nil {
		return "", cerr
	}
	if missingCount == 0 {
		return canonicalExisting, nil
	}
	parts := make([]string, 0, 1+missingCount)
	parts = append(parts, canonicalExisting)
	parts = append(parts, resolved[existingLen:]...)
	return filepath.Join(parts...), nil
}

func splitAbsPath(p string) (string, []string, error) {
	vol := filepath.VolumeName(p)
	rest := p[len(vol):]
	if rest == "" || !os.IsPathSeparator(rest[0]) {
		return "", nil, fmt.Errorf("path %q is not absolute", p)
	}
	root := vol + string(filepath.Separator)
	return root, splitRawComponents(rest), nil
}

func splitRawComponents(s string) []string {
	var parts []string
	start := 0
	for i := 0; i <= len(s); i++ {
		if i == len(s) || os.IsPathSeparator(s[i]) {
			if i > start {
				seg := s[start:i]
				if seg != "." {
					parts = append(parts, seg)
				}
			}
			start = i + 1
		}
	}
	return parts
}

func buildPath(root string, resolved []string, extra ...string) string {
	if len(resolved) == 0 && len(extra) == 0 {
		return root
	}
	var b strings.Builder
	b.WriteString(root)
	sep := string(filepath.Separator)
	wrote := false
	for _, seg := range resolved {
		if wrote {
			b.WriteString(sep)
		}
		b.WriteString(seg)
		wrote = true
	}
	for _, seg := range extra {
		if wrote {
			b.WriteString(sep)
		}
		b.WriteString(seg)
		wrote = true
	}
	return b.String()
}

func hasParentTraversal(p string) bool {
	norm := strings.ReplaceAll(p, "\\", "/")
	for _, seg := range strings.Split(norm, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

func isWithin(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func isReservedWindowsDevice(seg string) bool {
	if seg == "" {
		return false
	}
	name := seg
	if idx := strings.IndexByte(name, '.'); idx >= 0 {
		name = name[:idx]
	}
	switch strings.ToUpper(name) {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return true
	default:
		return false
	}
}
