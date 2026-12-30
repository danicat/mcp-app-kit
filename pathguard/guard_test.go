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

package pathguard

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
)

func isolateTestEnv(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	home := filepath.Join(base, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatalf("mkdir isolated home: %v", err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(base, "xdg-config"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(base, "xdg-cache"))
	t.Setenv("LOCALAPPDATA", filepath.Join(base, "localappdata"))
	t.Setenv("APPDATA", filepath.Join(base, "appdata"))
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

func TestDefaultDenyPatterns(t *testing.T) {
	isolateTestEnv(t)
	first := DefaultDenyPatterns()
	required := []string{
		".ssh", ".gnupg", ".aws", ".kube", ".docker", ".azure", ".gcp",
		".config/gcloud", "AppData/Roaming/gcloud", ".git-credentials",
		".netrc", ".npmrc", "Library/Keychains",
		"/etc", "/usr", "/bin", "/sbin", "/var", "/Library",
		"/System", "/proc", "/sys", "C:/Windows",
	}
	for _, want := range required {
		if !slices.Contains(first, want) {
			t.Errorf("DefaultDenyPatterns() missing %q", want)
		}
	}

	// Mutating the returned slice must not affect subsequent calls.
	first[0] = "mutated"
	second := DefaultDenyPatterns()
	if second[0] == "mutated" {
		t.Fatal("DefaultDenyPatterns() returned shared backing slice")
	}
}

func TestNewValidation(t *testing.T) {
	isolateTestEnv(t)
	validRoot := t.TempDir()
	loopDir := t.TempDir()
	loopA := filepath.Join(loopDir, "loop-a")
	loopB := filepath.Join(loopDir, "loop-b")
	if err := os.Symlink(loopB, loopA); err != nil {
		t.Fatalf("symlink loopA: %v", err)
	}
	if err := os.Symlink(loopA, loopB); err != nil {
		t.Fatalf("symlink loopB: %v", err)
	}

	tests := []struct {
		name    string
		cfg     Config
		wantErr bool
	}{
		{name: "default config", cfg: Config{}},
		{name: "valid extra root", cfg: Config{ExtraAllowedRoots: []string{validRoot}}},
		{name: "valid backslash deny pattern", cfg: Config{DenyPatterns: []string{`C:\Windows`, `Library\Keychains`}}},
		{name: "empty deny pattern", cfg: Config{DenyPatterns: []string{""}}, wantErr: true},
		{name: "whitespace deny pattern", cfg: Config{DenyPatterns: []string{"   "}}, wantErr: true},
		{name: "null byte deny pattern", cfg: Config{DenyPatterns: []string{".ssh\x00"}}, wantErr: true},
		{name: "traversal deny pattern", cfg: Config{DenyPatterns: []string{"../etc"}}, wantErr: true},
		{name: "dot deny pattern", cfg: Config{DenyPatterns: []string{"."}}, wantErr: true},
		{name: "root slash deny pattern", cfg: Config{DenyPatterns: []string{"/"}}, wantErr: true},
		{name: "drive root deny pattern", cfg: Config{DenyPatterns: []string{"C:/"}}, wantErr: true},
		{name: "empty extra root", cfg: Config{ExtraAllowedRoots: []string{""}}, wantErr: true},
		{name: "null byte extra root", cfg: Config{ExtraAllowedRoots: []string{validRoot + "\x00"}}, wantErr: true},
		{name: "relative extra root", cfg: Config{ExtraAllowedRoots: []string{"relative/dir"}}, wantErr: true},
		{name: "symlink loop extra root fails fast", cfg: Config{ExtraAllowedRoots: []string{loopA}}, wantErr: true},
		{name: "null byte plugin root", cfg: Config{PluginRoot: validRoot + "\x00"}, wantErr: true},
		{name: "symlink loop plugin root fails fast", cfg: Config{PluginRoot: loopA}, wantErr: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			g, err := New(tc.cfg)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("New(%+v) succeeded, want error", tc.cfg)
				}
				return
			}
			if err != nil {
				t.Fatalf("New(%+v) unexpected error: %v", tc.cfg, err)
			}
			if g == nil {
				t.Fatal("New() returned nil Guard without error")
			}
		})
	}
}

func TestValidateLocal(t *testing.T) {
	isolateTestEnv(t)
	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	allowed := []string{
		".",
		"README.md",
		"internal/app/server.go",
		"keychains/store.go",
		"internal/keychains/db.go",
		"myLibrary/Keychains/entry.go",
		"Library/KeychainsBackup/entry.go",
		"etc/config.yaml",
		"src/gcloud/client.go",
		"ssh/client.go",
		"windows/icon.png",
		"netrc_parser.go",
	}
	for _, rel := range allowed {
		if err := g.ValidateLocal(rel); err != nil {
			t.Errorf("ValidateLocal(%q) = %v, want nil", rel, err)
		}
	}

	denied := []string{
		"",
		"foo\x00bar",
		"/etc/passwd",
		"/tmp/file.txt",
		"..",
		"../secret.txt",
		"a/../../secret.txt",
		`..\secret.txt`,
		`a\..\..\secret.txt`,
		"C:/Windows/System32",
		`C:\Windows\System32`,
		"C:/foo/bar",
		"NUL",
		"con.txt",
		"sub/COM1",
		"sub/lpt9.log",
		".ssh",
		".ssh/id_ed25519",
		"nested/.SSH/config",
		".gnupg/secring.gpg",
		".aws/credentials",
		".kube/config",
		".docker/config.json",
		".azure/accessTokens.json",
		".gcp/sa.json",
		".config/gcloud/credentials.db",
		".git-credentials",
		".netrc",
		".npmrc",
		"Library/Keychains/login.keychain-db",
		`Library\Keychains\login.keychain-db`,
		"users/alice/library/keychains/test",
	}
	for _, rel := range denied {
		if err := g.ValidateLocal(rel); err == nil {
			t.Errorf("ValidateLocal(%q) = nil, want error", rel)
		}
	}
}

func TestDenyWindowsAndSystemPaths(t *testing.T) {
	isolateTestEnv(t)
	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	denied := []string{
		"/etc",
		"/etc/passwd",
		"/usr",
		"/usr/bin/env",
		"/bin",
		"/bin/sh",
		"/sbin",
		"/sbin/mount",
		"/Library",
		"/Library/Preferences",
		"/var",
		"/var/log/system.log",
		"/var/run/docker.sock",
		"/var/db/dslocal",
		"/var/root",
		"/System/Library",
		"/proc/self/environ",
		"/sys/kernel",
		"C:/Windows",
		"C:/Windows/System32/drivers/etc/hosts",
		`C:\Windows\System32`,
		`c:\windows`,
		"AppData/Roaming/gcloud/credentials.db",
		`C:\Users\alice\AppData\Roaming\gcloud\credentials.db`,
		`/Users/alice/Library/Keychains/login.keychain-db`,
		`C:\Users\alice\.ssh\id_rsa`,
		"/var/folders/xx/abcdef/T/ws/.ssh/id_rsa",
		"/private/var/folders/xx/abcdef/T/ws/.aws/credentials",
	}
	for _, p := range denied {
		if err := g.checkDenied(p); err == nil {
			t.Errorf("checkDenied(%q) = nil, want error", p)
		}
	}

	allowed := []string{
		"/Users/alice/projects/app/keychains/store.go",
		"/Users/alice/projects/app/etc/config.yaml",
		"/Users/alice/projects/app/usr/local.go",
		"/Users/alice/projects/app/bin/server",
		"/Users/alice/projects/app/sbin/helper",
		"/Users/alice/projects/app/var/data.json",
		"/Users/alice/Library/Application Support/app/state.json",
		"/Users/alice/projects/app/system/health.go",
		"/Users/alice/projects/app/proc/worker.go",
		"/Users/alice/projects/app/sys/info.go",
		"/var/folders/xx/abcdef/T/TestTempDir/workspace/file.txt",
		"/private/var/folders/xx/abcdef/T/TestTempDir/workspace/file.txt",
		"C:/WindowsOld/file.txt",
		"/etcetera/file.txt",
	}
	for _, p := range allowed {
		if err := g.checkDenied(p); err != nil {
			t.Errorf("checkDenied(%q) = %v, want nil", p, err)
		}
	}
}

func TestOpenRootAndAllowlist(t *testing.T) {
	isolateTestEnv(t)
	allowedDir := t.TempDir()
	allowedSubDir := filepath.Join(allowedDir, "sub")
	if err := os.MkdirAll(allowedSubDir, 0o755); err != nil {
		t.Fatalf("mkdir allowedSubDir: %v", err)
	}
	otherDir := t.TempDir()
	sshDir := filepath.Join(allowedDir, ".ssh")
	if err := os.MkdirAll(sshDir, 0o755); err != nil {
		t.Fatalf("mkdir sshDir: %v", err)
	}
	regularFile := filepath.Join(allowedDir, "file.txt")
	if err := os.WriteFile(regularFile, []byte("ok"), 0o644); err != nil {
		t.Fatalf("write regularFile: %v", err)
	}

	t.Run("default guard opens workspace and blocks denied dirs", func(t *testing.T) {
		g, err := New(Config{})
		if err != nil {
			t.Fatalf("New() error: %v", err)
		}

		root, err := g.OpenRoot(allowedDir)
		if err != nil {
			t.Fatalf("OpenRoot(%q) error: %v", allowedDir, err)
		}
		defer root.Close()

		data, err := root.ReadFile("file.txt")
		if err != nil || string(data) != "ok" {
			t.Fatalf("root.ReadFile(file.txt) = (%q, %v), want (\"ok\", nil)", string(data), err)
		}

		for _, bad := range []string{
			"",
			allowedDir + "\x00",
			".",
			"relative/dir",
			allowedDir + string(filepath.Separator) + "sub" + string(filepath.Separator) + "..",
			filepath.Join(allowedDir, "missing"),
			regularFile,
			sshDir,
			"/etc",
		} {
			if r, err := g.OpenRoot(bad); err == nil {
				_ = r.Close()
				t.Errorf("OpenRoot(%q) succeeded, want error", bad)
			}
		}
	})

	t.Run("allowlist permits configured roots and subdirs while blocking others", func(t *testing.T) {
		g, err := New(Config{
			ExtraAllowedRoots: []string{allowedDir},
		})
		if err != nil {
			t.Fatalf("New() error: %v", err)
		}

		if r, err := g.OpenRoot(allowedDir); err != nil {
			t.Fatalf("OpenRoot(allowedDir) error: %v", err)
		} else {
			_ = r.Close()
		}

		if r, err := g.OpenRoot(allowedSubDir); err != nil {
			t.Fatalf("OpenRoot(allowedSubDir) error: %v", err)
		} else {
			_ = r.Close()
		}

		if r, err := g.OpenRoot(otherDir); err == nil {
			_ = r.Close()
			t.Fatal("OpenRoot(otherDir) succeeded, want error")
		}

		// Denylist still overrides allowlist.
		if r, err := g.OpenRoot(sshDir); err == nil {
			_ = r.Close()
			t.Fatal("OpenRoot(sshDir) succeeded, want error")
		}
	})
}

func TestResolveReadAndWriteSymlinks(t *testing.T) {
	isolateTestEnv(t)
	ws := t.TempDir()
	outside := t.TempDir()

	insideFile := filepath.Join(ws, "docs", "readme.md")
	if err := os.MkdirAll(filepath.Dir(insideFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(insideFile, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}

	outsideFile := filepath.Join(outside, "secret.txt")
	if err := os.WriteFile(outsideFile, []byte("top-secret"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Internal safe symlink.
	if err := os.Symlink(insideFile, filepath.Join(ws, "good_link.md")); err != nil {
		t.Fatal(err)
	}
	// Symlink to outside file.
	if err := os.Symlink(outsideFile, filepath.Join(ws, "escape_file.txt")); err != nil {
		t.Fatal(err)
	}
	// Symlink to outside directory.
	if err := os.Symlink(outside, filepath.Join(ws, "escape_dir")); err != nil {
		t.Fatal(err)
	}
	// Dangling symlink pointing outside root.
	if err := os.Symlink(filepath.Join(outside, "future.txt"), filepath.Join(ws, "dangling_escape.txt")); err != nil {
		t.Fatal(err)
	}
	// Dangling symlink directory pointing outside root.
	if err := os.Symlink(filepath.Join(outside, "future_dir"), filepath.Join(ws, "dangling_dir")); err != nil {
		t.Fatal(err)
	}
	// Relative dangling symlink inside a symlinked outside directory.
	outsideSub := filepath.Join(outside, "sub")
	if err := os.MkdirAll(outsideSub, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../rel_future.txt", filepath.Join(outsideSub, "rel_dangling")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideSub, filepath.Join(ws, "link_to_outside_sub")); err != nil {
		t.Fatal(err)
	}
	// Internal symlink pointing into denied .ssh directory inside root.
	sshDir := filepath.Join(ws, ".ssh")
	if err := os.MkdirAll(sshDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sshDir, "id_rsa"), []byte("key"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(sshDir, "id_rsa"), filepath.Join(ws, "innocent_name")); err != nil {
		t.Fatal(err)
	}

	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	// Valid existing file and valid internal symlink.
	if got, err := g.ResolveRead(ws, "docs/readme.md"); err != nil {
		t.Fatalf("ResolveRead(docs/readme.md) error: %v", err)
	} else if !strings.HasSuffix(got, filepath.Join("docs", "readme.md")) {
		t.Fatalf("ResolveRead unexpected path: %q", got)
	}

	if _, err := g.ResolveRead(ws, "good_link.md"); err != nil {
		t.Fatalf("ResolveRead(good_link.md) error: %v", err)
	}

	// Not-yet-created nested write target inside ws must succeed.
	if got, err := g.ResolveWrite(ws, "newdir/nested/output.json"); err != nil {
		t.Fatalf("ResolveWrite(newdir/nested/output.json) error: %v", err)
	} else if !strings.HasSuffix(got, filepath.Join("newdir", "nested", "output.json")) {
		t.Fatalf("ResolveWrite unexpected path: %q", got)
	}

	// Escapes and denied symlink targets must all fail.
	badRels := []string{
		"escape_file.txt",
		"escape_dir/secret.txt",
		"escape_dir/new_output.txt",
		"dangling_escape.txt",
		"dangling_dir/child.txt",
		"link_to_outside_sub/rel_dangling",
		"innocent_name",
	}
	for _, rel := range badRels {
		if got, err := g.ResolveRead(ws, rel); err == nil {
			t.Errorf("ResolveRead(%q) = %q, want error", rel, got)
		}
		if got, err := g.ResolveWrite(ws, rel); err == nil {
			t.Errorf("ResolveWrite(%q) = %q, want error", rel, got)
		}
	}
}

func TestPluginRootProtection(t *testing.T) {
	isolateTestEnv(t)
	base := t.TempDir()
	pluginDir := filepath.Join(base, "plugin")
	siblingDir := filepath.Join(base, "plugin-data")
	if err := os.MkdirAll(pluginDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(siblingDir, 0o755); err != nil {
		t.Fatal(err)
	}
	asset := filepath.Join(pluginDir, "asset.txt")
	if err := os.WriteFile(asset, []byte("bundle"), 0o644); err != nil {
		t.Fatal(err)
	}
	pluginAlias := filepath.Join(base, "plugin-link")
	if err := os.Symlink(pluginDir, pluginAlias); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PLUGIN_ROOT", pluginDir)

	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	// Reading from PluginRoot is permitted.
	if _, err := g.ResolveRead(pluginDir, "asset.txt"); err != nil {
		t.Fatalf("ResolveRead inside PluginRoot failed: %v", err)
	}

	// Writing inside PluginRoot (existing, nonexistent, equal, or via symlink) must fail.
	if err := g.AssertNotPluginRoot(pluginDir); err == nil {
		t.Error("AssertNotPluginRoot(pluginDir) = nil, want error")
	}
	if err := g.AssertNotPluginRoot(filepath.Join(pluginDir, "new", "state.json")); err == nil {
		t.Error("AssertNotPluginRoot(nested new file) = nil, want error")
	}
	if err := g.AssertNotPluginRoot(filepath.Join(pluginAlias, "state.json")); err == nil {
		t.Error("AssertNotPluginRoot(symlinked plugin root) = nil, want error")
	}
	if _, err := g.ResolveWrite(pluginDir, "state.json"); err == nil {
		t.Error("ResolveWrite inside PluginRoot succeeded, want error")
	}

	// Sibling with shared prefix must be allowed.
	if err := g.AssertNotPluginRoot(filepath.Join(siblingDir, "state.json")); err != nil {
		t.Errorf("AssertNotPluginRoot(siblingDir) = %v, want nil", err)
	}
	if _, err := g.ResolveWrite(siblingDir, "state.json"); err != nil {
		t.Errorf("ResolveWrite(siblingDir) = %v, want nil", err)
	}
}

func TestWriteFileAtomic(t *testing.T) {
	isolateTestEnv(t)
	dir := t.TempDir()
	target := filepath.Join(dir, "secret.json")

	if err := WriteFileAtomic(target, []byte(`{"v":1}`), 0o600); err != nil {
		t.Fatalf("WriteFileAtomic(new) error: %v", err)
	}

	info, err := os.Stat(target)
	if err != nil {
		t.Fatalf("stat target: %v", err)
	}
	if runtime.GOOS != "windows" {
		if got := info.Mode().Perm(); got != 0o600 {
			t.Fatalf("file perm = %o, want 0600", got)
		}
	}
	data, err := os.ReadFile(target)
	if err != nil || string(data) != `{"v":1}` {
		t.Fatalf("read target = (%q, %v), want ({\"v\":1}, nil)", string(data), err)
	}

	// Overwrite with different mode and content.
	if err := WriteFileAtomic(target, []byte(`{"v":2}`), 0o640); err != nil {
		t.Fatalf("WriteFileAtomic(overwrite) error: %v", err)
	}
	info, err = os.Stat(target)
	if err != nil {
		t.Fatalf("stat target after overwrite: %v", err)
	}
	if runtime.GOOS != "windows" {
		if got := info.Mode().Perm(); got != 0o640 {
			t.Fatalf("overwritten perm = %o, want 0640", got)
		}
	}

	// Rename failure (target is a directory) must remove the temp file.
	dirTarget := filepath.Join(dir, "existing-dir")
	if err := os.Mkdir(dirTarget, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := WriteFileAtomic(dirTarget, []byte("fail"), 0o600); err == nil {
		t.Fatal("WriteFileAtomic(existing dir) succeeded, want error")
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.Contains(e.Name(), ".tmp-") {
			t.Errorf("leftover temp file found: %s", e.Name())
		}
	}

	// Concurrent writes under -race.
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			payload := fmt.Appendf(nil, "worker-%d", id)
			if err := WriteFileAtomic(target, payload, 0o600); err != nil {
				t.Errorf("concurrent WriteFileAtomic(%d) error: %v", id, err)
			}
		}(i)
	}
	wg.Wait()
}

func TestWriteFileAtomicInRoot(t *testing.T) {
	isolateTestEnv(t)
	dir := t.TempDir()
	subDir := filepath.Join(dir, "nested")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}

	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatalf("os.OpenRoot: %v", err)
	}
	defer root.Close()

	if err := WriteFileAtomicInRoot(root, "nested/config.json", []byte("alpha"), 0o600); err != nil {
		t.Fatalf("WriteFileAtomicInRoot(new) error: %v", err)
	}
	info, err := os.Stat(filepath.Join(subDir, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		if got := info.Mode().Perm(); got != 0o600 {
			t.Fatalf("perm = %o, want 0600", got)
		}
	}
	gotData, err := root.ReadFile("nested/config.json")
	if err != nil || string(gotData) != "alpha" {
		t.Fatalf("ReadFile = (%q, %v), want (\"alpha\", nil)", string(gotData), err)
	}

	// Overwrite cleanly.
	if err := WriteFileAtomicInRoot(root, "nested/config.json", []byte("beta"), 0o644); err != nil {
		t.Fatalf("WriteFileAtomicInRoot(overwrite) error: %v", err)
	}
	gotData, err = root.ReadFile("nested/config.json")
	if err != nil || string(gotData) != "beta" {
		t.Fatalf("ReadFile after overwrite = (%q, %v), want (\"beta\", nil)", string(gotData), err)
	}

	// Rename failure over existing directory must clean up temp file.
	if err := WriteFileAtomicInRoot(root, "nested", []byte("fail"), 0o600); err == nil {
		t.Fatal("WriteFileAtomicInRoot(existing dir) succeeded, want error")
	}

	for _, checkDir := range []string{dir, subDir} {
		entries, err := os.ReadDir(checkDir)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if strings.Contains(e.Name(), ".tmp-") {
				t.Errorf("leftover temp file in %s: %s", checkDir, e.Name())
			}
		}
	}

	// Validation errors.
	if err := WriteFileAtomicInRoot(nil, "a.txt", nil, 0o600); err == nil {
		t.Error("WriteFileAtomicInRoot(nil root) succeeded, want error")
	}
	for _, bad := range []string{"", ".", "../escape.txt", "/abs.txt", "a\x00b"} {
		if err := WriteFileAtomicInRoot(root, bad, []byte("x"), 0o600); err == nil {
			t.Errorf("WriteFileAtomicInRoot(%q) succeeded, want error", bad)
		}
	}

	// Concurrent writes inside root under -race.
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			payload := fmt.Appendf(nil, "root-worker-%d", id)
			if err := WriteFileAtomicInRoot(root, "nested/config.json", payload, 0o600); err != nil {
				t.Errorf("concurrent WriteFileAtomicInRoot(%d) error: %v", id, err)
			}
		}(i)
	}
	wg.Wait()
}

func TestMidDotDotDanglingSymlinkEscape(t *testing.T) {
	isolateTestEnv(t)
	parent := t.TempDir()
	root := filepath.Join(parent, "ws")
	outside := filepath.Join(parent, "outside-secret")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	outsideName := filepath.Base(outside)

	// dirlink -> <outsideDir> (absolute), mid-dotdot -> dirlink/../<outsideName>/does-not-exist
	// Build the raw target without filepath.Join so "dirlink/.." is preserved verbatim.
	sep := string(filepath.Separator)
	if err := os.Symlink(outside, filepath.Join(root, "dirlink")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(
		strings.Join([]string{"dirlink", "..", outsideName, "does-not-exist"}, sep),
		filepath.Join(root, "mid-dotdot"),
	); err != nil {
		t.Fatal(err)
	}

	// Relative dirlink variant: rel-dirlink -> ../<outsideName>
	if err := os.Symlink(strings.Join([]string{"..", outsideName}, sep), filepath.Join(root, "rel-dirlink")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(
		strings.Join([]string{"rel-dirlink", "..", outsideName, "does-not-exist"}, sep),
		filepath.Join(root, "rel-mid-dotdot"),
	); err != nil {
		t.Fatal(err)
	}

	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	for _, rel := range []string{
		"mid-dotdot",
		"mid-dotdot/nested.txt",
		"rel-mid-dotdot",
		"rel-mid-dotdot/nested.txt",
	} {
		if got, err := g.ResolveRead(root, rel); err == nil {
			t.Errorf("ResolveRead(%q) = %q, want escape error", rel, got)
		}
		if got, err := g.ResolveWrite(root, rel); err == nil {
			t.Errorf("ResolveWrite(%q) = %q, want escape error", rel, got)
		}
		if err := EnsureConfined([]string{root}, filepath.Join(root, rel)); !errors.Is(err, ErrOutsideRoot) {
			t.Errorf("EnsureConfined(%q) = %v, want ErrOutsideRoot", rel, err)
		}
	}
}

func TestResolveRoot(t *testing.T) {
	isolateTestEnv(t)
	base := t.TempDir()
	ws := filepath.Join(base, "workspace")
	sub := filepath.Join(ws, "sub")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(base, "ws-link")
	if err := os.Symlink(ws, alias); err != nil {
		t.Fatal(err)
	}
	regFile := filepath.Join(base, "file.txt")
	if err := os.WriteFile(regFile, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	sshDir := filepath.Join(ws, ".ssh")
	if err := os.MkdirAll(sshDir, 0o755); err != nil {
		t.Fatal(err)
	}

	g, err := New(Config{ExtraAllowedRoots: []string{ws}})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	resolvedWS, err := g.ResolveRoot(ws)
	if err != nil {
		t.Fatalf("ResolveRoot(ws) error: %v", err)
	}
	resolvedAlias, err := g.ResolveRoot(alias)
	if err != nil {
		t.Fatalf("ResolveRoot(alias) error: %v", err)
	}
	if resolvedAlias != resolvedWS {
		t.Fatalf("ResolveRoot(alias) = %q, want %q", resolvedAlias, resolvedWS)
	}

	other := t.TempDir()
	badCases := []string{
		"",
		ws + "\x00",
		sub + string(filepath.Separator) + "..",
		filepath.Join(ws, "missing"),
		regFile,
		sshDir,
		other,
		"/etc",
		"/var/log",
	}
	for _, dir := range badCases {
		if got, err := g.ResolveRoot(dir); err == nil {
			t.Errorf("ResolveRoot(%q) = %q, want error", dir, got)
		}
	}

	var nilGuard *Guard
	if _, err := nilGuard.ResolveRoot(ws); err == nil {
		t.Error("nil Guard.ResolveRoot succeeded, want error")
	}
}

func TestEnsureConfined(t *testing.T) {
	isolateTestEnv(t)
	base := t.TempDir()
	rootA := filepath.Join(base, "root-a")
	rootB := filepath.Join(base, "root-b")
	sibling := filepath.Join(base, "root-a-other")
	for _, d := range []string{rootA, rootB, sibling} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	insideFile := filepath.Join(rootB, "data.txt")
	if err := os.WriteFile(insideFile, []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	linkToB := filepath.Join(rootA, "to-b.txt")
	if err := os.Symlink(insideFile, linkToB); err != nil {
		t.Fatal(err)
	}
	linkOutside := filepath.Join(rootA, "to-sibling.txt")
	if err := os.Symlink(filepath.Join(sibling, "secret.txt"), linkOutside); err != nil {
		t.Fatal(err)
	}

	roots := []string{rootA, rootB}

	// Confined targets must succeed.
	for _, target := range []string{
		rootA,
		filepath.Join(rootA, "nonexistent", "nested.txt"),
		insideFile,
		linkToB,
	} {
		if err := EnsureConfined(roots, target); err != nil {
			t.Errorf("EnsureConfined(%q) = %v, want nil", target, err)
		}
	}

	// Escaped targets must wrap ErrOutsideRoot.
	for _, target := range []string{
		sibling,
		filepath.Join(sibling, "secret.txt"),
		linkOutside,
		filepath.Join(rootA, "..", "root-a-other", "x.txt"),
	} {
		if err := EnsureConfined(roots, target); !errors.Is(err, ErrOutsideRoot) {
			t.Errorf("EnsureConfined(%q) = %v, want ErrOutsideRoot", target, err)
		}
	}

	// Fail-fast input validation.
	if err := EnsureConfined(nil, rootA); err == nil {
		t.Error("EnsureConfined(nil roots) = nil, want error")
	}
	if err := EnsureConfined([]string{}, rootA); err == nil {
		t.Error("EnsureConfined(empty roots) = nil, want error")
	}
	if err := EnsureConfined([]string{""}, rootA); err == nil {
		t.Error("EnsureConfined(blank root) = nil, want error")
	}
	if err := EnsureConfined(roots, ""); err == nil {
		t.Error("EnsureConfined(empty target) = nil, want error")
	}
	if err := EnsureConfined(roots, "relative/path.txt"); err == nil {
		t.Error("EnsureConfined(relative target) = nil, want error")
	}
	if err := EnsureConfined(roots, rootA+"\x00"); err == nil {
		t.Error("EnsureConfined(null target) = nil, want error")
	}
}

func TestWriteFileAtomicCreatesMissingParentDirs(t *testing.T) {
	isolateTestEnv(t)
	base := t.TempDir()
	target := filepath.Join(base, "a", "b", "c", "state.json")

	if err := WriteFileAtomic(target, []byte(`{"ok":true}`), 0o600); err != nil {
		t.Fatalf("WriteFileAtomic(missing parents) error: %v", err)
	}

	info, err := os.Stat(target)
	if err != nil {
		t.Fatalf("stat target: %v", err)
	}
	if runtime.GOOS != "windows" {
		if got := info.Mode().Perm(); got != 0o600 {
			t.Fatalf("file perm = %o, want 0600", got)
		}
	}
	data, err := os.ReadFile(target)
	if err != nil || string(data) != `{"ok":true}` {
		t.Fatalf("read target = (%q, %v), want ({\"ok\":true}, nil)", string(data), err)
	}
}

func TestEvalDeepestCanonicalizesExistingPrefix(t *testing.T) {
	isolateTestEnv(t)
	ws := t.TempDir()
	existingFile := filepath.Join(ws, "doc.md")
	if err := os.WriteFile(existingFile, []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}

	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	// Real OS parity: ResolveRoot and evalDeepest must agree with filepath.EvalSymlinks.
	wantRoot, err := filepath.EvalSymlinks(ws)
	if err != nil {
		t.Fatalf("filepath.EvalSymlinks(%q): %v", ws, err)
	}
	gotRoot, err := g.ResolveRoot(ws)
	if err != nil {
		t.Fatalf("ResolveRoot(%q) error: %v", ws, err)
	}
	if gotRoot != wantRoot {
		t.Fatalf("ResolveRoot(%q) = %q, want %q", ws, gotRoot, wantRoot)
	}

	// Mixing raw (unexpanded) root with EvalSymlinks-expanded target (and vice versa) must succeed.
	if err := EnsureConfined([]string{wantRoot}, filepath.Join(ws, "doc.md")); err != nil {
		t.Fatalf("EnsureConfined(canonical root, raw existing file) = %v, want nil", err)
	}
	if err := EnsureConfined([]string{wantRoot}, filepath.Join(ws, "future", "nested.md")); err != nil {
		t.Fatalf("EnsureConfined(canonical root, raw non-existent file) = %v, want nil", err)
	}
	if err := EnsureConfined([]string{ws}, filepath.Join(wantRoot, "future", "nested.md")); err != nil {
		t.Fatalf("EnsureConfined(raw root, canonical non-existent file) = %v, want nil", err)
	}

	// Deterministic Windows 8.3 short-path canonicalization test (runs on all OSes):
	// simulate GetLongPathName expanding a short-name directory ("RUNNER~1") to
	// its canonical long-name directory ("runneradmin") while preserving non-existent tails.
	base := t.TempDir()
	shortDir := filepath.Join(base, "RUNNER~1", "workspace")
	longDir := filepath.Join(base, "runneradmin", "workspace")
	if err := os.MkdirAll(shortDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(longDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(shortDir, "note.md"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}

	realBase, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	realShortPrefix := filepath.Join(realBase, "RUNNER~1")
	realLongPrefix := filepath.Join(realBase, "runneradmin")

	origCanon := canonicalizeExistingPath
	t.Cleanup(func() { canonicalizeExistingPath = origCanon })
	canonicalizeExistingPath = func(p string) (string, error) {
		resolved, err := filepath.EvalSymlinks(p)
		if err != nil {
			return "", err
		}
		if resolved == realShortPrefix || strings.HasPrefix(resolved, realShortPrefix+string(filepath.Separator)) {
			return realLongPrefix + strings.TrimPrefix(resolved, realShortPrefix), nil
		}
		return resolved, nil
	}

	resolvedShortRoot, err := g.ResolveRoot(shortDir)
	if err != nil {
		t.Fatalf("ResolveRoot(shortDir) error: %v", err)
	}
	resolvedLongRoot, err := g.ResolveRoot(longDir)
	if err != nil {
		t.Fatalf("ResolveRoot(longDir) error: %v", err)
	}
	if resolvedShortRoot != resolvedLongRoot {
		t.Fatalf("ResolveRoot(shortDir) = %q, want %q", resolvedShortRoot, resolvedLongRoot)
	}

	// EnsureConfined, ResolveRead, and ResolveWrite must accept short-path targets
	// against long-path roots and long-path targets against short-path roots.
	if err := EnsureConfined([]string{longDir}, filepath.Join(shortDir, "note.md")); err != nil {
		t.Fatalf("EnsureConfined(long root, short existing file) = %v, want nil", err)
	}
	if err := EnsureConfined([]string{longDir}, filepath.Join(shortDir, "sub", "new.md")); err != nil {
		t.Fatalf("EnsureConfined(long root, short non-existent file) = %v, want nil", err)
	}
	if err := EnsureConfined([]string{shortDir}, filepath.Join(longDir, "sub", "new.md")); err != nil {
		t.Fatalf("EnsureConfined(short root, long non-existent file) = %v, want nil", err)
	}
	if got, err := g.ResolveRead(shortDir, "note.md"); err != nil {
		t.Fatalf("ResolveRead(shortDir, note.md) error: %v", err)
	} else if got != filepath.Join(resolvedLongRoot, "note.md") {
		t.Fatalf("ResolveRead(shortDir, note.md) = %q, want %q", got, filepath.Join(resolvedLongRoot, "note.md"))
	}
	if got, err := g.ResolveWrite(shortDir, "sub/new.md"); err != nil {
		t.Fatalf("ResolveWrite(shortDir, sub/new.md) error: %v", err)
	} else if got != filepath.Join(resolvedLongRoot, "sub", "new.md") {
		t.Fatalf("ResolveWrite(shortDir, sub/new.md) = %q, want %q", got, filepath.Join(resolvedLongRoot, "sub", "new.md"))
	}

	// Outside paths must still be rejected after canonicalization.
	outsideFile := filepath.Join(base, "RUNNER~1", "other", "escape.md")
	if err := EnsureConfined([]string{longDir}, outsideFile); !errors.Is(err, ErrOutsideRoot) {
		t.Fatalf("EnsureConfined(long root, outside short path) = %v, want ErrOutsideRoot", err)
	}
}

func TestResolveStandaloneAndModeContainment(t *testing.T) {
	isolatedHome := isolateTestEnv(t)

	base := t.TempDir()
	homeDir := filepath.Join(base, "home")
	wsDir := filepath.Join(base, "workspace")
	pluginDir := filepath.Join(homeDir, ".plugins", "my-app")
	outsideDir := filepath.Join(base, "outside")

	for _, d := range []string{
		filepath.Join(homeDir, "Documents"),
		wsDir,
		pluginDir,
		outsideDir,
	} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	g, err := New(Config{PluginRoot: pluginDir})
	if err != nil {
		t.Fatalf("New(Config): %v", err)
	}

	resolvedHome, err := g.ResolveRoot(homeDir)
	if err != nil {
		t.Fatalf("ResolveRoot(homeDir): %v", err)
	}
	resolvedWs, err := g.ResolveRoot(wsDir)
	if err != nil {
		t.Fatalf("ResolveRoot(wsDir): %v", err)
	}

	// 1. Unbound standalone mode accepts relative, ~/, and absolute paths inside $HOME.
	for _, tc := range []struct {
		name   string
		target string
		want   string
	}{
		{"relative", "Documents/sketch.png", filepath.Join(resolvedHome, "Documents", "sketch.png")},
		{"tilde", "~/Documents/notes.md", filepath.Join(resolvedHome, "Documents", "notes.md")},
		{"abs_in_home", filepath.Join(homeDir, "Documents", "export.psd"), filepath.Join(resolvedHome, "Documents", "export.psd")},
	} {
		got, err := g.ResolveModeWrite("", homeDir, tc.target)
		if err != nil {
			t.Fatalf("ResolveModeWrite(unbound, %s=%q) error: %v", tc.name, tc.target, err)
		}
		if got != tc.want {
			t.Fatalf("ResolveModeWrite(unbound, %s) = %q, want %q", tc.name, got, tc.want)
		}
	}

	// 2. Unbound standalone mode rejects escapes outside $HOME, denylisted dirs, and PLUGIN_ROOT.
	for _, bad := range []string{
		"../outside/escape.txt",
		"~/../outside/escape.txt",
		filepath.Join(outsideDir, "escape.txt"),
		".ssh/id_ed25519",
		"~/.aws/credentials",
		filepath.Join(pluginDir, "mutated.txt"),
		"~",
		"",
	} {
		if got, err := g.ResolveModeWrite("", homeDir, bad); err == nil {
			t.Fatalf("ResolveModeWrite(unbound, %q) = %q, want error", bad, got)
		}
	}

	// 3. Bound mode stays strictly inside workspace and rejects $HOME paths outside workspace.
	gotWs, err := g.ResolveModeWrite(wsDir, homeDir, "assets/layer.png")
	if err != nil {
		t.Fatalf("ResolveModeWrite(bound) error: %v", err)
	}
	if gotWs != filepath.Join(resolvedWs, "assets", "layer.png") {
		t.Fatalf("ResolveModeWrite(bound) = %q, want %q", gotWs, filepath.Join(resolvedWs, "assets", "layer.png"))
	}
	if got, err := g.ResolveModeWrite(wsDir, homeDir, filepath.Join(homeDir, "Documents", "notes.md")); err == nil {
		t.Fatalf("ResolveModeWrite(bound, abs home path) = %q, want error", got)
	}
	if got, err := g.ResolveModeRead(wsDir, homeDir, "~/Documents/notes.md"); err == nil {
		t.Fatalf("ResolveModeRead(bound, tilde path) = %q, want error", got)
	}

	// 4. Empty homeDir defaults to isolated os.UserHomeDir() (HOME / USERPROFILE).
	resolvedIsolatedHome, err := g.ResolveRoot(isolatedHome)
	if err != nil {
		t.Fatalf("ResolveRoot(isolatedHome): %v", err)
	}
	gotDefaultHome, err := g.ResolveStandaloneWrite("", "notes.md")
	if err != nil {
		t.Fatalf("ResolveStandaloneWrite(default home) error: %v", err)
	}
	if want := filepath.Join(resolvedIsolatedHome, "notes.md"); gotDefaultHome != want {
		t.Fatalf("ResolveStandaloneWrite(default home) = %q, want %q", gotDefaultHome, want)
	}
}

func TestSeleneSecurityBoundaries(t *testing.T) {
	isolateTestEnv(t)

	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	t.Run("missing tail dotdot and symlink hop budget", func(t *testing.T) {
		ws := t.TempDir()
		resolvedWS, err := g.ResolveRoot(ws)
		if err != nil {
			t.Fatalf("ResolveRoot: %v", err)
		}

		// Relative parent collapse inside a non-existent tail must resolve cleanly inside root.
		got, err := evalDeepest(filepath.Join(ws, "missing", "sub", "..", "leaf.txt"))
		if err != nil {
			t.Fatalf("evalDeepest(missing tail ..) error: %v", err)
		}
		want := filepath.Join(resolvedWS, "missing", "leaf.txt")
		if got != want {
			t.Fatalf("evalDeepest(missing tail ..) = %q, want %q", got, want)
		}

		// Symlink chain exceeding maxSymlinkHops must fail fast.
		if runtime.GOOS != "windows" {
			chainDir := filepath.Join(ws, "chain")
			if err := os.MkdirAll(chainDir, 0o755); err != nil {
				t.Fatal(err)
			}
			prev := filepath.Join(chainDir, "target.txt")
			if err := os.WriteFile(prev, []byte("ok"), 0o644); err != nil {
				t.Fatal(err)
			}
			for i := range maxSymlinkHops + 2 {
				next := filepath.Join(chainDir, fmt.Sprintf("link-%02d", i))
				if err := os.Symlink(prev, next); err != nil {
					t.Fatal(err)
				}
				prev = next
			}
			if _, err := evalDeepest(prev); err == nil {
				t.Fatal("evalDeepest(deep symlink chain) = nil, want hop-limit error")
			}
		}
	})

	t.Run("denylist drive-relative and prefix boundaries", func(t *testing.T) {
		for _, denied := range []string{
			"C:Windows/System32/cmd.exe",
			"c:windows",
			"/etc",
			"/etc/passwd",
			"C:/Windows/System32",
		} {
			if err := g.checkDenied(denied); err == nil {
				t.Errorf("checkDenied(%q) = nil, want error", denied)
			}
		}
		for _, allowed := range []string{
			"/etc2/app.conf",
			"C:/WindowsOld/file.txt",
			"0:/Windows/file.txt",
			"@:/Windows/file.txt",
		} {
			if err := g.checkDenied(allowed); err != nil {
				t.Errorf("checkDenied(%q) = %v, want nil", allowed, err)
			}
		}
		for _, tc := range []struct {
			in   string
			want bool
		}{
			{"a:/x", true}, {"z:/x", true}, {"A:/x", true}, {"Z:/x", true},
			{"@:/x", false}, {"[:/x", false}, {"`:/x", false}, {"{:/x", false}, {"a", false},
		} {
			if got := hasDrivePrefix(tc.in); got != tc.want {
				t.Errorf("hasDrivePrefix(%q) = %v, want %v", tc.in, got, tc.want)
			}
		}
		for _, reserved := range []string{"CON", "nul", "COM1.txt", "LPT9.log"} {
			if err := g.ValidateLocal(reserved); err == nil {
				t.Errorf("ValidateLocal(%q) = nil, want reserved device error", reserved)
			}
		}
		if err := g.ValidateLocal("CONSOLE.txt"); err != nil {
			t.Errorf("ValidateLocal(CONSOLE.txt) = %v, want nil", err)
		}
	})

	t.Run("atomic write empty file, dir collision cleanup, and validation", func(t *testing.T) {
		ws := t.TempDir()
		emptyPath := filepath.Join(ws, "empty.txt")
		if err := WriteFileAtomic(emptyPath, nil, 0o600); err != nil {
			t.Fatalf("WriteFileAtomic(empty) error: %v", err)
		}
		raw, err := os.ReadFile(emptyPath)
		if err != nil || len(raw) != 0 {
			t.Fatalf("ReadFile(empty) = (%q, %v), want empty", raw, err)
		}

		// Writing onto an existing directory must fail and clean up its sibling temp file.
		existingDir := filepath.Join(ws, "subdir")
		if err := os.MkdirAll(existingDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := WriteFileAtomic(existingDir, []byte("x"), 0o600); err == nil {
			t.Fatal("WriteFileAtomic(existing dir) = nil, want error")
		}
		entries, err := os.ReadDir(ws)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if strings.Contains(e.Name(), ".tmp-") {
				t.Fatalf("leaked temp file after failed WriteFileAtomic: %s", e.Name())
			}
		}

		root, err := g.OpenRoot(ws)
		if err != nil {
			t.Fatalf("OpenRoot: %v", err)
		}
		defer root.Close()
		if err := WriteFileAtomicInRoot(root, "subdir", []byte("x"), 0o600); err == nil {
			t.Fatal("WriteFileAtomicInRoot(existing dir) = nil, want error")
		}
		if err := WriteFileAtomic("", []byte("x"), 0o600); err == nil {
			t.Fatal("WriteFileAtomic(empty path) = nil, want error")
		}
		if err := WriteFileAtomic(filepath.Join(ws, "bad\x00name"), []byte("x"), 0o600); err == nil {
			t.Fatal("WriteFileAtomic(null path) = nil, want error")
		}
		if err := WriteFileAtomicInRoot(nil, "a.txt", []byte("x"), 0o600); err == nil {
			t.Fatal("WriteFileAtomicInRoot(nil root) = nil, want error")
		}
		if err := WriteFileAtomicInRoot(root, "bad\x00.txt", []byte("x"), 0o600); err == nil {
			t.Fatal("WriteFileAtomicInRoot(null rel) = nil, want error")
		}
	})
}

func TestResolveHomeDir(t *testing.T) {
	isolatedHome := isolateTestEnv(t)

	g, err := New(Config{})
	if err != nil {
		t.Fatalf("New() error: %v", err)
	}

	resolvedHome, err := g.ResolveRoot(isolatedHome)
	if err != nil {
		t.Fatalf("ResolveRoot(isolatedHome) error: %v", err)
	}

	projectDir := filepath.Join(isolatedHome, "projects", "demo")
	if err := os.MkdirAll(projectDir, 0o755); err != nil {
		t.Fatalf("mkdir projectDir: %v", err)
	}
	resolvedProject, err := g.ResolveRoot(projectDir)
	if err != nil {
		t.Fatalf("ResolveRoot(projectDir) error: %v", err)
	}

	regularFile := filepath.Join(projectDir, "README.md")
	if err := os.WriteFile(regularFile, []byte("# demo\n"), 0o600); err != nil {
		t.Fatalf("write README.md: %v", err)
	}

	sshDir := filepath.Join(isolatedHome, ".ssh")
	if err := os.MkdirAll(sshDir, 0o700); err != nil {
		t.Fatalf("mkdir .ssh: %v", err)
	}

	outsideDir := t.TempDir()

	// Valid home root and subdirectory targets.
	for _, tc := range []struct {
		name   string
		target string
		want   string
	}{
		{name: "empty_defaults_to_home", target: "", want: resolvedHome},
		{name: "dot_defaults_to_home", target: ".", want: resolvedHome},
		{name: "tilde_defaults_to_home", target: "~", want: resolvedHome},
		{name: "tilde_slash_defaults_to_home", target: "~/", want: resolvedHome},
		{name: "tilde_subdir", target: "~/projects/demo", want: resolvedProject},
		{name: "relative_subdir", target: "projects/demo", want: resolvedProject},
		{name: "absolute_subdir", target: projectDir, want: resolvedProject},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := g.ResolveHomeDir("", tc.target)
			if err != nil {
				t.Fatalf("ResolveHomeDir(%q) error: %v", tc.target, err)
			}
			if got != tc.want {
				t.Fatalf("ResolveHomeDir(%q) = %q, want %q", tc.target, got, tc.want)
			}
		})
	}

	// Rejected targets: outside $HOME, denylisted dirs, regular files, missing dirs, null bytes.
	for _, bad := range []string{
		outsideDir,
		"../outside",
		"~/../outside",
		sshDir,
		"~/.ssh",
		regularFile,
		filepath.Join(isolatedHome, "does-not-exist"),
		"bad\x00path",
	} {
		if got, err := g.ResolveHomeDir("", bad); err == nil {
			t.Errorf("ResolveHomeDir(%q) = %q, want error", bad, got)
		}
	}

	if _, err := g.ResolveHomeDir("", outsideDir); !errors.Is(err, ErrOutsideRoot) {
		t.Fatalf("ResolveHomeDir(outsideDir) error = %v, want errors.Is(ErrOutsideRoot)", err)
	}

	if runtime.GOOS != "windows" {
		escapeLink := filepath.Join(isolatedHome, "escape-link")
		if err := os.Symlink(outsideDir, escapeLink); err != nil {
			t.Fatalf("symlink: %v", err)
		}
		if got, err := g.ResolveHomeDir("", escapeLink); !errors.Is(err, ErrOutsideRoot) {
			t.Fatalf("ResolveHomeDir(symlink outside) = (%q, %v), want ErrOutsideRoot", got, err)
		}
	}
}
