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

package worktree

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func isolateTestEnv(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	home := filepath.Join(base, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatalf("mkdir isolated home: %v", err)
	}
	gitConfig := filepath.Join(base, "gitconfig")
	if err := os.WriteFile(gitConfig, nil, 0o600); err != nil {
		t.Fatalf("create isolated gitconfig: %v", err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(base, "xdg-config"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(base, "xdg-cache"))
	t.Setenv("LOCALAPPDATA", filepath.Join(base, "localappdata"))
	t.Setenv("APPDATA", filepath.Join(base, "appdata"))
	t.Setenv("GIT_CONFIG_GLOBAL", gitConfig)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	for _, key := range []string{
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
		t.Setenv(key, "")
	}
	return home
}

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(sanitizedGitEnv(),
		"GIT_AUTHOR_NAME=Test User",
		"GIT_AUTHOR_EMAIL=test@example.com",
		"GIT_COMMITTER_NAME=Test User",
		"GIT_COMMITTER_EMAIL=test@example.com",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v in %s failed: %v\n%s", args, dir, err, string(out))
	}
}

func TestDetectInputValidation(t *testing.T) {
	isolateTestEnv(t)
	ctx := context.Background()
	tmp := t.TempDir()
	filePath := filepath.Join(tmp, "not-a-dir.txt")
	if err := os.WriteFile(filePath, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	if _, err := Detect(ctx, ""); err == nil {
		t.Error("Detect(empty) succeeded, want error")
	}
	if _, err := Detect(ctx, tmp+"\x00"); err == nil {
		t.Error("Detect(null byte) succeeded, want error")
	}
	if _, err := Detect(ctx, filepath.Join(tmp, "missing")); err == nil {
		t.Error("Detect(missing) succeeded, want error")
	}
	if _, err := Detect(ctx, filePath); err == nil {
		t.Error("Detect(file) succeeded, want error")
	}

	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := Detect(canceled, tmp); err == nil {
		t.Error("Detect(canceled ctx) succeeded, want error")
	}
}

func TestDetectNonGitDirectory(t *testing.T) {
	isolateTestEnv(t)
	dir := t.TempDir()
	info, err := Detect(context.Background(), dir)
	if err != nil {
		t.Fatalf("Detect(non-git) error: %v", err)
	}
	if info.Kind != KindNone {
		t.Fatalf("Kind = %q, want %q", info.Kind, KindNone)
	}
	if key := RepoKey(info); key != "" {
		t.Fatalf("RepoKey(KindNone) = %q, want empty", key)
	}
}

func TestDetectPrimaryUnbornLinkedAndDetached(t *testing.T) {
	isolateTestEnv(t)
	base := t.TempDir()
	repoDir := filepath.Join(base, "demo-repo")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		t.Fatal(err)
	}
	runGit(t, repoDir, "init", "-b", "main")

	subDir := filepath.Join(repoDir, "pkg", "sub")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()

	// 1. Unborn HEAD (no commits yet) at root and subdir.
	for _, target := range []string{repoDir, subDir} {
		info, err := Detect(ctx, target)
		if err != nil {
			t.Fatalf("Detect(unborn %q) error: %v", target, err)
		}
		if info.Kind != KindPrimary {
			t.Errorf("unborn %q Kind = %q, want %q", target, info.Kind, KindPrimary)
		}
		if info.RepoName != "demo-repo" {
			t.Errorf("unborn %q RepoName = %q, want demo-repo", target, info.RepoName)
		}
		if info.Branch != "main" {
			t.Errorf("unborn %q Branch = %q, want main", target, info.Branch)
		}
		if info.Root == "" || info.CommonDir == "" {
			t.Errorf("unborn %q missing Root/CommonDir: %+v", target, info)
		}
	}

	// Create initial commit.
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hi\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, repoDir, "add", "README.md")
	runGit(t, repoDir, "commit", "-m", "initial")

	// 2. Primary repo root, subdir, and symlinked path.
	primaryInfo, err := Detect(ctx, repoDir)
	if err != nil {
		t.Fatalf("Detect(primary root) error: %v", err)
	}
	if primaryInfo.Kind != KindPrimary || primaryInfo.RepoName != "demo-repo" || primaryInfo.Branch != "main" {
		t.Fatalf("unexpected primaryInfo: %+v", primaryInfo)
	}

	subInfo, err := Detect(ctx, subDir)
	if err != nil {
		t.Fatalf("Detect(primary subdir) error: %v", err)
	}
	if subInfo != primaryInfo {
		t.Fatalf("primary subdir info = %+v, want %+v", subInfo, primaryInfo)
	}

	linkRepo := filepath.Join(base, "repo-symlink")
	if err := os.Symlink(repoDir, linkRepo); err != nil {
		t.Fatal(err)
	}
	linkInfo, err := Detect(ctx, linkRepo)
	if err != nil {
		t.Fatalf("Detect(symlinked repo) error: %v", err)
	}
	if RepoKey(linkInfo) != RepoKey(primaryInfo) {
		t.Fatalf("RepoKey(symlink) = %q, want %q", RepoKey(linkInfo), RepoKey(primaryInfo))
	}

	// Inside .git directory itself is not a work tree.
	dotGitInfo, err := Detect(ctx, filepath.Join(repoDir, ".git"))
	if err != nil {
		t.Fatalf("Detect(.git) error: %v", err)
	}
	if dotGitInfo.Kind != KindNone {
		t.Fatalf("Detect(.git) Kind = %q, want %q", dotGitInfo.Kind, KindNone)
	}

	// 3. Linked worktree at root and subdir.
	wtDir := filepath.Join(base, "feature-wt")
	runGit(t, repoDir, "worktree", "add", "-b", "feat/worktree", wtDir)
	wtSub := filepath.Join(wtDir, "nested", "dir")
	if err := os.MkdirAll(wtSub, 0o755); err != nil {
		t.Fatal(err)
	}

	wtInfo, err := Detect(ctx, wtDir)
	if err != nil {
		t.Fatalf("Detect(linked wt) error: %v", err)
	}
	if wtInfo.Kind != KindLinked {
		t.Fatalf("linked wt Kind = %q, want %q", wtInfo.Kind, KindLinked)
	}
	if wtInfo.RepoName != "demo-repo" {
		t.Fatalf("linked wt RepoName = %q, want demo-repo", wtInfo.RepoName)
	}
	if wtInfo.Branch != "feat/worktree" {
		t.Fatalf("linked wt Branch = %q, want feat/worktree", wtInfo.Branch)
	}
	if wtInfo.CommonDir != primaryInfo.CommonDir {
		t.Fatalf("linked wt CommonDir = %q, want %q", wtInfo.CommonDir, primaryInfo.CommonDir)
	}
	if RepoKey(wtInfo) != RepoKey(primaryInfo) {
		t.Fatalf("RepoKey(linked) = %q, want %q", RepoKey(wtInfo), RepoKey(primaryInfo))
	}

	wtSubInfo, err := Detect(ctx, wtSub)
	if err != nil {
		t.Fatalf("Detect(linked wt subdir) error: %v", err)
	}
	if wtSubInfo != wtInfo {
		t.Fatalf("linked wt subdir info = %+v, want %+v", wtSubInfo, wtInfo)
	}

	// 4. Detached HEAD on linked worktree.
	runGit(t, wtDir, "checkout", "--detach", "HEAD")
	detachedInfo, err := Detect(ctx, wtDir)
	if err != nil {
		t.Fatalf("Detect(detached wt) error: %v", err)
	}
	if detachedInfo.Kind != KindLinked {
		t.Fatalf("detached Kind = %q, want %q", detachedInfo.Kind, KindLinked)
	}
	if detachedInfo.Branch != "" {
		t.Fatalf("detached Branch = %q, want empty", detachedInfo.Branch)
	}
	if RepoKey(detachedInfo) != RepoKey(primaryInfo) {
		t.Fatalf("RepoKey(detached) = %q, want %q", RepoKey(detachedInfo), RepoKey(primaryInfo))
	}
}

func TestRepoKeyFallbackAndJSON(t *testing.T) {
	isolateTestEnv(t)
	dir := t.TempDir()
	info := Info{
		Kind: KindPrimary,
		Root: dir,
	}
	key := RepoKey(info)
	if key == "" {
		t.Fatal("RepoKey with Root fallback returned empty string")
	}

	raw, err := json.Marshal(Info{Kind: KindNone})
	if err != nil {
		t.Fatalf("json.Marshal error: %v", err)
	}
	if string(raw) != `{"kind":"none"}` {
		t.Fatalf("json.Marshal(KindNone) = %s, want {\"kind\":\"none\"}", string(raw))
	}
}
