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

// Package worktree detects Git primary and linked worktrees and derives stable
// repository identity keys across worktrees.
package worktree

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Kind classifies how a directory relates to a Git repository.
type Kind string

const (
	// KindNone indicates the directory is not inside a Git work tree.
	KindNone Kind = "none"
	// KindPrimary indicates the directory is inside a repository's primary checkout.
	KindPrimary Kind = "primary"
	// KindLinked indicates the directory is inside a linked git worktree.
	KindLinked Kind = "linked"
)

// Info describes the Git worktree metadata detected for a directory.
type Info struct {
	Kind      Kind   `json:"kind"`
	Root      string `json:"root,omitempty"`
	CommonDir string `json:"common_dir,omitempty"`
	RepoName  string `json:"repo_name,omitempty"`
	Branch    string `json:"branch,omitempty"`
}

// Detect inspects dir using a single git rev-parse invocation and returns its
// worktree classification and canonical repository metadata.
func Detect(ctx context.Context, dir string) (Info, error) {
	if ctx == nil {
		return Info{}, errors.New("worktree: context must not be nil")
	}
	if dir == "" {
		return Info{}, errors.New("worktree: directory must not be empty")
	}
	if strings.ContainsRune(dir, 0) {
		return Info{}, errors.New("worktree: directory contains null byte")
	}

	absDir, err := filepath.Abs(dir)
	if err != nil {
		return Info{}, fmt.Errorf("worktree: resolve directory %q: %w", dir, err)
	}
	stat, err := os.Stat(absDir)
	if err != nil {
		return Info{}, fmt.Errorf("worktree: stat directory %q: %w", dir, err)
	}
	if !stat.IsDir() {
		return Info{}, fmt.Errorf("worktree: %q is not a directory", dir)
	}

	baseDir := canonicalPath(absDir)

	stdout, stderr, runErr := runGitRevParse(ctx, baseDir,
		"--show-toplevel", "--git-dir", "--git-common-dir", "--abbrev-ref", "HEAD",
	)
	if runErr != nil {
		if ctx.Err() != nil {
			return Info{}, fmt.Errorf("worktree: git rev-parse in %q: %w", dir, ctx.Err())
		}
		if isNotWorkTreeError(stderr) {
			return Info{Kind: KindNone}, nil
		}
		// Handle empty repositories with an unborn HEAD (no commits yet).
		if isUnbornHeadError(stderr) {
			lines := splitOutputLines(stdout)
			if len(lines) < 3 {
				fallbackOut, fallbackErr, err2 := runGitRevParse(ctx, baseDir,
					"--show-toplevel", "--git-dir", "--git-common-dir",
				)
				if err2 != nil {
					if isNotWorkTreeError(fallbackErr) {
						return Info{Kind: KindNone}, nil
					}
					return Info{}, fmt.Errorf("worktree: git rev-parse in %q: %w: %s", dir, err2, strings.TrimSpace(fallbackErr))
				}
				lines = splitOutputLines(fallbackOut)
			}
			return buildInfo(ctx, baseDir, lines, true)
		}
		return Info{}, fmt.Errorf("worktree: git rev-parse in %q: %w: %s", dir, runErr, strings.TrimSpace(stderr))
	}

	lines := splitOutputLines(stdout)
	return buildInfo(ctx, baseDir, lines, false)
}

// RepoKey returns a stable canonical repository identity key for info so linked
// worktrees share identity with their primary checkout.
func RepoKey(info Info) string {
	if info.CommonDir != "" {
		return canonicalPath(info.CommonDir)
	}
	if info.Root != "" {
		return canonicalPath(info.Root)
	}
	return ""
}

func runGitRevParse(ctx context.Context, dir string, args ...string) (string, string, error) {
	cmdArgs := append([]string{"-C", dir, "rev-parse"}, args...)
	cmd := exec.CommandContext(ctx, "git", cmdArgs...)
	cmd.Env = sanitizedGitEnv()

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	return stdout.String(), stderr.String(), err
}

func buildInfo(ctx context.Context, baseDir string, lines []string, unborn bool) (Info, error) {
	if len(lines) < 3 {
		return Info{}, fmt.Errorf("worktree: unexpected git rev-parse output (got %d lines, want at least 3)", len(lines))
	}

	root := resolveGitPath(baseDir, lines[0])
	gitDir := resolveGitPath(baseDir, lines[1])
	commonDir := resolveGitPath(baseDir, lines[2])

	kind := KindLinked
	if gitDir == commonDir {
		kind = KindPrimary
	}

	var branch string
	if !unborn && len(lines) >= 4 {
		b := strings.TrimSpace(lines[3])
		if b != "" && b != "HEAD" {
			branch = b
		}
	} else if unborn {
		branch = readUnbornBranch(ctx, baseDir)
	}

	return Info{
		Kind:      kind,
		Root:      root,
		CommonDir: commonDir,
		RepoName:  deriveRepoName(commonDir, root),
		Branch:    branch,
	}, nil
}

func resolveGitPath(baseDir, p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	if !filepath.IsAbs(p) {
		p = filepath.Join(baseDir, p)
	}
	return canonicalPath(p)
}

func canonicalPath(p string) string {
	cleaned := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return filepath.Clean(resolved)
	}
	return cleaned
}

func deriveRepoName(commonDir, root string) string {
	if commonDir != "" {
		base := filepath.Base(commonDir)
		if base == ".git" {
			parent := filepath.Dir(commonDir)
			if name := filepath.Base(parent); name != "" && name != "." && name != string(filepath.Separator) {
				return name
			}
		} else if strings.HasSuffix(base, ".git") {
			if name := strings.TrimSuffix(base, ".git"); name != "" {
				return name
			}
		}
	}
	if root != "" {
		if name := filepath.Base(root); name != "" && name != "." && name != string(filepath.Separator) {
			return name
		}
	}
	return ""
}

func readUnbornBranch(ctx context.Context, dir string) string {
	cmd := exec.CommandContext(ctx, "git", "-C", dir, "symbolic-ref", "--short", "HEAD")
	cmd.Env = sanitizedGitEnv()
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Run(); err != nil {
		return ""
	}
	b := strings.TrimSpace(stdout.String())
	if b == "HEAD" {
		return ""
	}
	return b
}

func splitOutputLines(out string) []string {
	trimmed := strings.TrimRight(out, "\r\n")
	if trimmed == "" {
		return nil
	}
	raw := strings.Split(trimmed, "\n")
	lines := make([]string, len(raw))
	for i, line := range raw {
		lines[i] = strings.TrimSuffix(line, "\r")
	}
	return lines
}

func isNotWorkTreeError(stderr string) bool {
	lower := strings.ToLower(stderr)
	return strings.Contains(lower, "not a git repository") ||
		strings.Contains(lower, "must be run in a work tree")
}

func isUnbornHeadError(stderr string) bool {
	lower := strings.ToLower(stderr)
	return strings.Contains(lower, "ambiguous argument 'head'") ||
		strings.Contains(lower, "unknown revision")
}

func sanitizedGitEnv() []string {
	env := os.Environ()
	out := make([]string, 0, len(env))
	for _, kv := range env {
		if strings.HasPrefix(kv, "GIT_DIR=") ||
			strings.HasPrefix(kv, "GIT_WORK_TREE=") ||
			strings.HasPrefix(kv, "GIT_COMMON_DIR=") ||
			strings.HasPrefix(kv, "GIT_INDEX_FILE=") {
			continue
		}
		out = append(out, kv)
	}
	return out
}
