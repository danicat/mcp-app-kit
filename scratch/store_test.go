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

package scratch_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/danicat/mcp-app-kit/pathguard"
	"github.com/danicat/mcp-app-kit/scratch"
	"github.com/modelcontextprotocol/go-sdk/mcp"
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

func TestNewStore_Validation(t *testing.T) {
	isolateTestEnv(t)

	t.Run("rejects empty DataDir", func(t *testing.T) {
		if _, err := scratch.NewStore(scratch.Options{AppScheme: "demo"}); err == nil {
			t.Fatal("NewStore with empty DataDir succeeded, want error")
		}
	})

	t.Run("rejects invalid AppScheme", func(t *testing.T) {
		dir := t.TempDir()
		for _, scheme := range []string{"", "1demo", "my_app", "my app", "http://", "demo:1"} {
			_, err := scratch.NewStore(scratch.Options{
				DataDir:   dir,
				AppScheme: scheme,
			})
			if !errors.Is(err, scratch.ErrInvalidScheme) {
				t.Errorf("NewStore(scheme=%q) err = %v, want ErrInvalidScheme", scheme, err)
			}
		}
	})

	t.Run("normalizes uppercase RFC 3986 scheme and sets BaseDir", func(t *testing.T) {
		dir := t.TempDir()
		st, err := scratch.NewStore(scratch.Options{
			DataDir:   dir,
			AppScheme: "Paint-Studio+1.0",
		})
		if err != nil {
			t.Fatalf("NewStore failed: %v", err)
		}
		wantBase := filepath.Join(dir, "scratch")
		if st.BaseDir() != wantBase {
			t.Fatalf("BaseDir() = %q, want %q", st.BaseDir(), wantBase)
		}
		sess, err := st.NewSession()
		if err != nil {
			t.Fatalf("NewSession failed: %v", err)
		}
		uri, err := st.URI(sess.ID, "canvas.png")
		if err != nil {
			t.Fatalf("URI failed: %v", err)
		}
		if !strings.HasPrefix(uri, "paint-studio+1.0://scratch/") {
			t.Fatalf("URI = %q, want lowercase scheme prefix", uri)
		}
	})

	t.Run("rejects DataDir inside PLUGIN_ROOT", func(t *testing.T) {
		pluginRoot := t.TempDir()
		guard, err := pathguard.New(pathguard.Config{PluginRoot: pluginRoot})
		if err != nil {
			t.Fatalf("pathguard.New failed: %v", err)
		}
		if _, err := scratch.NewStore(scratch.Options{
			DataDir:   pluginRoot,
			AppScheme: "demo",
			Guard:     guard,
		}); err == nil {
			t.Fatal("NewStore inside PLUGIN_ROOT succeeded, want error")
		}
		if _, err := scratch.NewStore(scratch.Options{
			DataDir:   filepath.Join(pluginRoot, "nested"),
			AppScheme: "demo",
			Guard:     guard,
		}); err == nil {
			t.Fatal("NewStore under PLUGIN_ROOT succeeded, want error")
		}
	})

	t.Run("rejects negative TTL or MaxSessions", func(t *testing.T) {
		dir := t.TempDir()
		if _, err := scratch.NewStore(scratch.Options{
			DataDir:   dir,
			AppScheme: "demo",
			TTL:       -time.Second,
		}); err == nil {
			t.Fatal("NewStore with negative TTL succeeded, want error")
		}
		if _, err := scratch.NewStore(scratch.Options{
			DataDir:     dir,
			AppScheme:   "demo",
			MaxSessions: -1,
		}); err == nil {
			t.Fatal("NewStore with negative MaxSessions succeeded, want error")
		}
	})
}

func TestStore_MultiSessionIsolation(t *testing.T) {
	isolateTestEnv(t)

	st, err := scratch.NewStore(scratch.Options{
		DataDir:   t.TempDir(),
		AppScheme: "speedgrapher",
	})
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	s1, err := st.NewSession()
	if err != nil {
		t.Fatalf("NewSession(1) failed: %v", err)
	}
	s2, err := st.NewSession()
	if err != nil {
		t.Fatalf("NewSession(2) failed: %v", err)
	}
	if s1.ID == s2.ID {
		t.Fatalf("expected distinct session IDs, got identical %q", s1.ID)
	}
	if len(s1.ID) != 22 {
		t.Fatalf("len(s1.ID) = %d, want 22", len(s1.ID))
	}

	m1, err := st.WriteFile(s1.ID, "draft.md", []byte("# Session One\n"), "text/markdown")
	if err != nil {
		t.Fatalf("WriteFile(s1) failed: %v", err)
	}
	m2, err := st.WriteFile(s2.ID, "draft.md", []byte("# Session Two\n"), "text/markdown")
	if err != nil {
		t.Fatalf("WriteFile(s2) failed: %v", err)
	}
	if m1.URI == m2.URI {
		t.Fatalf("expected distinct URIs, got %q", m1.URI)
	}

	got1, readMeta1, err := st.ReadFile(s1.ID, "draft.md")
	if err != nil {
		t.Fatalf("ReadFile(s1) failed: %v", err)
	}
	if string(got1) != "# Session One\n" || readMeta1.SessionID != s1.ID {
		t.Fatalf("ReadFile(s1) = (%q, %+v)", got1, readMeta1)
	}

	got2, readMeta2, err := st.ReadFile(s2.ID, "draft.md")
	if err != nil {
		t.Fatalf("ReadFile(s2) failed: %v", err)
	}
	if string(got2) != "# Session Two\n" || readMeta2.SessionID != s2.ID {
		t.Fatalf("ReadFile(s2) = (%q, %+v)", got2, readMeta2)
	}

	// List single session vs all sessions (deterministically sorted by URI).
	list1, err := st.ListFiles(s1.ID)
	if err != nil {
		t.Fatalf("ListFiles(s1) failed: %v", err)
	}
	if len(list1) != 1 || list1[0].URI != m1.URI {
		t.Fatalf("ListFiles(s1) = %+v, want single %q", list1, m1.URI)
	}

	listAll, err := st.ListFiles("")
	if err != nil {
		t.Fatalf("ListFiles(all) failed: %v", err)
	}
	if len(listAll) != 2 {
		t.Fatalf("ListFiles(all) len = %d, want 2", len(listAll))
	}
	if listAll[0].URI >= listAll[1].URI {
		t.Fatalf("ListFiles(all) not sorted by URI: %q >= %q", listAll[0].URI, listAll[1].URI)
	}

	// Delete s1 and confirm s2 remains untouched.
	if err := st.DeleteSession(s1.ID); err != nil {
		t.Fatalf("DeleteSession(s1) failed: %v", err)
	}
	if _, _, err := st.ReadFile(s1.ID, "draft.md"); !errors.Is(err, scratch.ErrNotFound) {
		t.Fatalf("ReadFile(deleted s1) err = %v, want ErrNotFound", err)
	}
	if got, _, err := st.ReadFile(s2.ID, "draft.md"); err != nil || string(got) != "# Session Two\n" {
		t.Fatalf("ReadFile(s2 after deleting s1) = (%q, %v)", got, err)
	}
	// Deleting an already deleted session succeeds cleanly.
	if err := st.DeleteSession(s1.ID); err != nil {
		t.Fatalf("second DeleteSession(s1) failed: %v", err)
	}
}

func TestStore_SecurityAndGuardRejections(t *testing.T) {
	isolateTestEnv(t)

	st, err := scratch.NewStore(scratch.Options{
		DataDir:   t.TempDir(),
		AppScheme: "paint",
	})
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}
	sess, err := st.NewSession()
	if err != nil {
		t.Fatalf("NewSession failed: %v", err)
	}

	t.Run("rejects invalid session IDs", func(t *testing.T) {
		badIDs := []string{
			"",
			"short",
			strings.Repeat("a", 65),
			"../other123",
			"abc/def123",
			"abc\\def123",
			"abc.def123",
			"abc def123",
			"abcdefgh\x00",
		}
		for _, id := range badIDs {
			if err := st.ValidateSessionID(id); !errors.Is(err, scratch.ErrInvalidSession) {
				t.Errorf("ValidateSessionID(%q) = %v, want ErrInvalidSession", id, err)
			}
			if _, err := st.WriteFile(id, "ok.txt", []byte("x"), ""); !errors.Is(err, scratch.ErrInvalidSession) {
				t.Errorf("WriteFile(bad session %q) = %v, want ErrInvalidSession", id, err)
			}
			if _, _, err := st.ReadFile(id, "ok.txt"); !errors.Is(err, scratch.ErrInvalidSession) {
				t.Errorf("ReadFile(bad session %q) = %v, want ErrInvalidSession", id, err)
			}
			if err := st.DeleteSession(id); !errors.Is(err, scratch.ErrInvalidSession) {
				t.Errorf("DeleteSession(bad session %q) = %v, want ErrInvalidSession", id, err)
			}
		}
	})

	t.Run("rejects traversal, absolute, NUL, and denylisted file names", func(t *testing.T) {
		badNames := []string{
			"",
			".",
			"..",
			"../escape.txt",
			"sub/../../escape.txt",
			"/etc/passwd",
			"bad\x00name.txt",
			".ssh/id_rsa",
			".aws/credentials",
			".git-credentials",
			".netrc",
		}
		for _, name := range badNames {
			if _, err := st.WriteFile(sess.ID, name, []byte("x"), ""); err == nil {
				t.Errorf("WriteFile(name=%q) succeeded, want error", name)
			}
			if _, _, err := st.ReadFile(sess.ID, name); err == nil {
				t.Errorf("ReadFile(name=%q) succeeded, want error", name)
			}
		}
	})

	t.Run("rejects malicious URIs in ParseURI", func(t *testing.T) {
		badURIs := []string{
			"",
			"other://scratch/" + sess.ID + "/draft.md",
			"paint://wronghost/" + sess.ID + "/draft.md",
			"paint://scratch/" + sess.ID + "/draft.md?raw=1",
			"paint://scratch/" + sess.ID + "/draft.md#frag",
			"paint://scratch/short/draft.md",
			"paint://scratch/" + sess.ID + "/../secret.txt",
			"paint://scratch/" + sess.ID + "/%2e%2e/secret.txt",
			"paint://scratch/" + sess.ID + "/a%2fb.txt",
			"paint://scratch/" + sess.ID + "/.ssh/id_rsa",
			"paint://scratch/" + sess.ID + "/.netrc",
			"paint://scratch/" + sess.ID + "/",
		}
		for _, raw := range badURIs {
			if _, _, err := st.ParseURI(raw); err == nil {
				t.Errorf("ParseURI(%q) succeeded, want error", raw)
			}
		}
		if _, _, err := st.ParseURI("other://scratch/" + sess.ID + "/draft.md"); !errors.Is(err, scratch.ErrInvalidScheme) {
			t.Errorf("ParseURI wrong scheme err = %v, want ErrInvalidScheme", err)
		}
	})

	t.Run("rejects symlink escapes", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("symlink creation requires elevated privileges on Windows")
		}
		outsideDir := t.TempDir()
		outsideFile := filepath.Join(outsideDir, "secret.txt")
		if err := os.WriteFile(outsideFile, []byte("top-secret"), 0o600); err != nil {
			t.Fatalf("write outside file: %v", err)
		}

		// File symlink escaping session directory.
		linkFile := filepath.Join(sess.Dir, "escape.txt")
		if err := os.Symlink(outsideFile, linkFile); err != nil {
			t.Fatalf("symlink file: %v", err)
		}
		if _, _, err := st.ReadFile(sess.ID, "escape.txt"); err == nil {
			t.Fatal("ReadFile followed escaping symlink, want error")
		}
		if _, err := st.WriteFile(sess.ID, "escape.txt", []byte("pwn"), ""); err == nil {
			t.Fatal("WriteFile followed escaping symlink, want error")
		}

		// Directory symlink escaping session directory for non-existent file.
		linkSubdir := filepath.Join(sess.Dir, "linked")
		if err := os.Symlink(outsideDir, linkSubdir); err != nil {
			t.Fatalf("symlink dir: %v", err)
		}
		if _, err := st.WriteFile(sess.ID, "linked/new.txt", []byte("pwn"), ""); err == nil {
			t.Fatal("WriteFile wrote through escaping dir symlink, want error")
		}

		// Session directory itself replaced with a symlink escaping BaseDir.
		evilSessionID := "evilSession12345"
		evilSessionLink := filepath.Join(st.BaseDir(), evilSessionID)
		if err := os.Symlink(outsideDir, evilSessionLink); err != nil {
			t.Fatalf("symlink session dir: %v", err)
		}
		if _, err := st.WriteFile(evilSessionID, "note.txt", []byte("x"), ""); err == nil {
			t.Fatal("WriteFile accepted symlink session dir, want error")
		}
		if _, _, err := st.ReadFile(evilSessionID, "secret.txt"); err == nil {
			t.Fatal("ReadFile accepted symlink session dir, want error")
		}
		if err := st.DeleteSession(evilSessionID); err == nil {
			t.Fatal("DeleteSession accepted symlink session dir, want error")
		}
	})

	t.Run("missing file returns ErrNotFound", func(t *testing.T) {
		if _, _, err := st.ReadFile(sess.ID, "does-not-exist.md"); !errors.Is(err, scratch.ErrNotFound) {
			t.Fatalf("ReadFile(missing) err = %v, want ErrNotFound", err)
		}
	})
}

func TestStore_TTLAndMaxSessionsPruning(t *testing.T) {
	isolateTestEnv(t)

	t.Run("TTL expiration with injectable Clock", func(t *testing.T) {
		now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
		clock := func() time.Time { return now }

		dataDir := t.TempDir()
		st, err := scratch.NewStore(scratch.Options{
			DataDir:     dataDir,
			AppScheme:   "demo",
			TTL:         time.Hour,
			MaxSessions: 10,
			Clock:       clock,
		})
		if err != nil {
			t.Fatalf("NewStore failed: %v", err)
		}

		s1, err := st.NewSession()
		if err != nil {
			t.Fatalf("NewSession(1) failed: %v", err)
		}

		now = now.Add(30 * time.Minute)
		s2, err := st.NewSession()
		if err != nil {
			t.Fatalf("NewSession(2) failed: %v", err)
		}

		// Writing a file into s1 must not reset its creation timestamp.
		if _, err := st.WriteFile(s1.ID, "note.txt", []byte("hi"), "text/plain"); err != nil {
			t.Fatalf("WriteFile(s1) failed: %v", err)
		}
		if _, err := st.WriteFile(s2.ID, "note.txt", []byte("still-fresh"), "text/plain"); err != nil {
			t.Fatalf("WriteFile(s2) failed: %v", err)
		}

		// At t0 + 61m, s1 is older than 1h TTL while s2 is 31m old.
		now = now.Add(31 * time.Minute)
		pruned, err := st.Prune()
		if err != nil {
			t.Fatalf("Prune failed: %v", err)
		}
		if pruned != 1 {
			t.Fatalf("Prune() = %d, want 1", pruned)
		}
		if _, _, err := st.ReadFile(s1.ID, "note.txt"); !errors.Is(err, scratch.ErrNotFound) {
			t.Fatalf("expired s1 still readable: err=%v", err)
		}
		if data, _, err := st.ReadFile(s2.ID, "note.txt"); err != nil || string(data) != "still-fresh" {
			t.Fatalf("fresh s2 read = (%q, %v)", data, err)
		}

		// Fresh store instance on same DataDir also prunes expired sessions using on-disk modtime.
		now = now.Add(35 * time.Minute)
		reopened, err := scratch.NewStore(scratch.Options{
			DataDir:     dataDir,
			AppScheme:   "demo",
			TTL:         time.Hour,
			MaxSessions: 10,
			Clock:       clock,
		})
		if err != nil {
			t.Fatalf("NewStore(reopened) failed: %v", err)
		}
		pruned, err = reopened.Prune()
		if err != nil {
			t.Fatalf("reopened.Prune failed: %v", err)
		}
		if pruned != 1 {
			t.Fatalf("reopened.Prune() = %d, want 1", pruned)
		}
	})

	t.Run("MaxSessions trims oldest sessions on NewSession", func(t *testing.T) {
		now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
		st, err := scratch.NewStore(scratch.Options{
			DataDir:     t.TempDir(),
			AppScheme:   "demo",
			TTL:         24 * time.Hour,
			MaxSessions: 2,
			Clock:       func() time.Time { return now },
		})
		if err != nil {
			t.Fatalf("NewStore failed: %v", err)
		}

		s1, err := st.NewSession()
		if err != nil {
			t.Fatalf("NewSession(1) failed: %v", err)
		}
		if _, err := st.WriteFile(s1.ID, "a.txt", []byte("1"), "text/plain"); err != nil {
			t.Fatalf("WriteFile(s1) failed: %v", err)
		}

		// Even with an identical frozen clock timestamp, creation order breaks ties.
		s2, err := st.NewSession()
		if err != nil {
			t.Fatalf("NewSession(2) failed: %v", err)
		}
		if _, err := st.WriteFile(s2.ID, "b.txt", []byte("2"), "text/plain"); err != nil {
			t.Fatalf("WriteFile(s2) failed: %v", err)
		}

		now = now.Add(time.Minute)
		s3, err := st.NewSession()
		if err != nil {
			t.Fatalf("NewSession(3) failed: %v", err)
		}
		if _, err := st.WriteFile(s3.ID, "c.txt", []byte("3"), "text/plain"); err != nil {
			t.Fatalf("WriteFile(s3) failed: %v", err)
		}

		if _, _, err := st.ReadFile(s1.ID, "a.txt"); !errors.Is(err, scratch.ErrNotFound) {
			t.Fatalf("oldest session s1 should have been pruned, got err=%v", err)
		}
		if _, _, err := st.ReadFile(s2.ID, "b.txt"); err != nil {
			t.Fatalf("s2 should survive: %v", err)
		}
		if _, _, err := st.ReadFile(s3.ID, "c.txt"); err != nil {
			t.Fatalf("s3 should survive: %v", err)
		}
	})
}

func TestStore_MCPResourceTemplateAndResourceLink(t *testing.T) {
	isolateTestEnv(t)

	st, err := scratch.NewStore(scratch.Options{
		DataDir:   t.TempDir(),
		AppScheme: "paint-studio",
	})
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	sess, err := st.NewSession()
	if err != nil {
		t.Fatalf("NewSession failed: %v", err)
	}

	mdContent := "# Ephemeral Draft\n\nHello from scratch!\n"
	mdMeta, err := st.WriteFile(sess.ID, "draft.md", []byte(mdContent), "text/markdown")
	if err != nil {
		t.Fatalf("WriteFile(draft.md) failed: %v", err)
	}

	pngBytes := []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01, 0x02, 0xFF}
	pngMeta, err := st.WriteFile(sess.ID, "sketch.png", pngBytes, "image/png")
	if err != nil {
		t.Fatalf("WriteFile(sketch.png) failed: %v", err)
	}

	svgContent := `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>`
	svgMeta, err := st.WriteFile(sess.ID, "icon.svg", []byte(svgContent), "")
	if err != nil {
		t.Fatalf("WriteFile(icon.svg) failed: %v", err)
	}

	binBytes := []byte{0x00, 0xFE, 0xED, 0xFA, 0xCE}
	binMeta, err := st.WriteFile(sess.ID, "raw.unknownext", binBytes, "")
	if err != nil {
		t.Fatalf("WriteFile(raw.unknownext) failed: %v", err)
	}
	if binMeta.MIMEType != "application/octet-stream" {
		t.Fatalf("inferred MIME for unknown ext = %q, want application/octet-stream", binMeta.MIMEType)
	}

	// Verify ResourceLink fields and JSON marshaling.
	link := st.ResourceLink(pngMeta, "Sketch Preview")
	if link.URI != pngMeta.URI || link.Name != "sketch.png" || link.Title != "Sketch Preview" || link.MIMEType != "image/png" {
		t.Fatalf("ResourceLink = %+v", link)
	}
	if link.Size == nil || *link.Size != int64(len(pngBytes)) {
		t.Fatalf("ResourceLink.Size = %v, want %d", link.Size, len(pngBytes))
	}
	rawLink, err := json.Marshal(link)
	if err != nil {
		t.Fatalf("json.Marshal(ResourceLink) failed: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(rawLink, &decoded); err != nil {
		t.Fatalf("json.Unmarshal(ResourceLink) failed: %v", err)
	}
	if decoded["type"] != "resource_link" || decoded["uri"] != pngMeta.URI || decoded["title"] != "Sketch Preview" {
		t.Fatalf("marshaled ResourceLink = %s", rawLink)
	}

	// End-to-end MCP server/client via InMemoryTransports.
	srv := mcp.NewServer(&mcp.Implementation{Name: "scratch-test", Version: "v0.1.0"}, nil)
	if err := st.RegisterResourceTemplate(srv, "paint-scratch", "Per-session scratch files"); err != nil {
		t.Fatalf("RegisterResourceTemplate failed: %v", err)
	}

	ctx := context.Background()
	stTransport, ctTransport := mcp.NewInMemoryTransports()
	ss, err := srv.Connect(ctx, stTransport, nil)
	if err != nil {
		t.Fatalf("server Connect failed: %v", err)
	}
	defer func() { _ = ss.Close() }()

	client := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "v0.1.0"}, nil)
	cs, err := client.Connect(ctx, ctTransport, nil)
	if err != nil {
		t.Fatalf("client Connect failed: %v", err)
	}
	defer func() { _ = cs.Close() }()

	tmpls, err := cs.ListResourceTemplates(ctx, nil)
	if err != nil {
		t.Fatalf("ListResourceTemplates failed: %v", err)
	}
	if len(tmpls.ResourceTemplates) != 1 || tmpls.ResourceTemplates[0].URITemplate != "paint-studio://scratch/{session}/{name}" {
		t.Fatalf("ResourceTemplates = %+v", tmpls.ResourceTemplates)
	}

	// Read text/markdown -> Text branch.
	mdRes, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: mdMeta.URI})
	if err != nil {
		t.Fatalf("ReadResource(md) failed: %v", err)
	}
	if len(mdRes.Contents) != 1 {
		t.Fatalf("ReadResource(md) len(Contents) = %d, want 1", len(mdRes.Contents))
	}
	if mdRes.Contents[0].Text != mdContent || mdRes.Contents[0].Blob != nil || mdRes.Contents[0].MIMEType != "text/markdown" {
		t.Fatalf("ReadResource(md) content = %+v", mdRes.Contents[0])
	}

	// Read image/svg+xml -> Text branch.
	svgRes, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: svgMeta.URI})
	if err != nil {
		t.Fatalf("ReadResource(svg) failed: %v", err)
	}
	if len(svgRes.Contents) != 1 || svgRes.Contents[0].Text != svgContent || svgRes.Contents[0].Blob != nil {
		t.Fatalf("ReadResource(svg) content = %+v", svgRes.Contents)
	}

	// Read image/png -> Blob branch.
	pngRes, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: pngMeta.URI})
	if err != nil {
		t.Fatalf("ReadResource(png) failed: %v", err)
	}
	if len(pngRes.Contents) != 1 {
		t.Fatalf("ReadResource(png) len(Contents) = %d, want 1", len(pngRes.Contents))
	}
	if !bytes.Equal(pngRes.Contents[0].Blob, pngBytes) || pngRes.Contents[0].Text != "" || pngRes.Contents[0].MIMEType != "image/png" {
		t.Fatalf("ReadResource(png) content = %+v", pngRes.Contents[0])
	}

	// Read application/octet-stream -> Blob branch.
	binRes, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: binMeta.URI})
	if err != nil {
		t.Fatalf("ReadResource(bin) failed: %v", err)
	}
	if len(binRes.Contents) != 1 || !bytes.Equal(binRes.Contents[0].Blob, binBytes) || binRes.Contents[0].Text != "" {
		t.Fatalf("ReadResource(bin) content = %+v", binRes.Contents)
	}

	// Missing file returns error.
	missingURI, err := st.URI(sess.ID, "missing.md")
	if err != nil {
		t.Fatalf("URI(missing) failed: %v", err)
	}
	if _, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: missingURI}); err == nil {
		t.Fatal("ReadResource(missing) succeeded, want error")
	}
}

func TestStore_Concurrency(t *testing.T) {
	isolateTestEnv(t)

	st, err := scratch.NewStore(scratch.Options{
		DataDir:     t.TempDir(),
		AppScheme:   "race-test",
		MaxSessions: 64,
	})
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	const workers = 12
	var wg sync.WaitGroup
	errCh := make(chan error, workers)

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()

			sess, err := st.NewSession()
			if err != nil {
				errCh <- fmt.Errorf("worker %d NewSession: %w", id, err)
				return
			}

			fileName := fmt.Sprintf("note-%d.md", id)
			payload := fmt.Sprintf("worker-%d-content", id)
			meta, err := st.WriteFile(sess.ID, fileName, []byte(payload), "text/markdown")
			if err != nil {
				errCh <- fmt.Errorf("worker %d WriteFile: %w", id, err)
				return
			}

			got, _, err := st.ReadFile(sess.ID, fileName)
			if err != nil {
				errCh <- fmt.Errorf("worker %d ReadFile: %w", id, err)
				return
			}
			if string(got) != payload {
				errCh <- fmt.Errorf("worker %d content = %q, want %q", id, got, payload)
				return
			}

			sid, name, err := st.ParseURI(meta.URI)
			if err != nil || sid != sess.ID || name != fileName {
				errCh <- fmt.Errorf("worker %d ParseURI(%q) = (%q, %q, %v)", id, meta.URI, sid, name, err)
				return
			}

			if _, err := st.ListFiles(sess.ID); err != nil {
				errCh <- fmt.Errorf("worker %d ListFiles(session): %w", id, err)
				return
			}
			if _, err := st.ListFiles(""); err != nil {
				errCh <- fmt.Errorf("worker %d ListFiles(all): %w", id, err)
				return
			}
			if _, err := st.Prune(); err != nil {
				errCh <- fmt.Errorf("worker %d Prune: %w", id, err)
				return
			}
			if err := st.DeleteSession(sess.ID); err != nil {
				errCh <- fmt.Errorf("worker %d DeleteSession: %w", id, err)
				return
			}
		}(i)
	}

	wg.Wait()
	close(errCh)

	for err := range errCh {
		t.Error(err)
	}
}

func TestScratchPathGuards(t *testing.T) {
	isolateTestEnv(t)

	dataDir := t.TempDir()
	workspaceDir := t.TempDir()

	st, err := scratch.NewStore(scratch.Options{
		DataDir:   dataDir,
		AppScheme: "demo",
	})
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	rootFromPkg, err := scratch.RootDir(dataDir)
	if err != nil {
		t.Fatalf("RootDir(%q) failed: %v", dataDir, err)
	}
	if st.RootDir() != st.BaseDir() || st.RootDir() != rootFromPkg {
		t.Fatalf("RootDir mismatch: store.RootDir=%q store.BaseDir=%q pkg.RootDir=%q", st.RootDir(), st.BaseDir(), rootFromPkg)
	}

	var nilStore *scratch.Store
	if nilStore.RootDir() != "" {
		t.Fatalf("nil Store.RootDir() = %q, want empty", nilStore.RootDir())
	}
	if nilStore.IsScratchPath(rootFromPkg) {
		t.Fatal("nil Store.IsScratchPath() = true, want false")
	}

	if _, err := scratch.RootDir(""); err == nil {
		t.Fatal("RootDir(\"\") = nil, want error")
	}
	if _, err := scratch.RootDir("bad\x00dir"); err == nil {
		t.Fatal("RootDir(null) = nil, want error")
	}

	sess, err := st.NewSession()
	if err != nil {
		t.Fatalf("NewSession failed: %v", err)
	}

	namedSession := filepath.Join(rootFromPkg, "fkIGqt_abc123")
	if err := os.MkdirAll(filepath.Join(namedSession, "deep", "nested"), 0o700); err != nil {
		t.Fatalf("mkdir nested scratch dir: %v", err)
	}
	siblingDir := filepath.Join(dataDir, "scratch-other")
	if err := os.MkdirAll(siblingDir, 0o700); err != nil {
		t.Fatalf("mkdir sibling dir: %v", err)
	}

	scratchPaths := []struct {
		name string
		path string
	}{
		{name: "exact_scratch_root", path: rootFromPkg},
		{name: "active_session_dir", path: sess.Dir},
		{name: "named_session_subdir", path: namedSession},
		{name: "deep_nested_path", path: filepath.Join(namedSession, "deep", "nested")},
		{name: "nonexistent_child_inside_scratch", path: filepath.Join(rootFromPkg, "not-created-yet", "child", "leaf")},
	}

	// On macOS, /var is a symlink to /private/var; verify both spellings match.
	if resolvedRoot, err := filepath.EvalSymlinks(rootFromPkg); err == nil && resolvedRoot != rootFromPkg {
		scratchPaths = append(scratchPaths,
			struct {
				name string
				path string
			}{name: "resolved_symlink_root", path: resolvedRoot},
			struct {
				name string
				path string
			}{name: "resolved_symlink_nonexistent_child", path: filepath.Join(resolvedRoot, "future-session", "draft")},
		)
	}

	for _, tc := range scratchPaths {
		t.Run("rejects_"+tc.name, func(t *testing.T) {
			if !st.IsScratchPath(tc.path) {
				t.Errorf("st.IsScratchPath(%q) = false, want true", tc.path)
			}
			if !scratch.IsScratchPath(dataDir, tc.path) {
				t.Errorf("scratch.IsScratchPath(%q, %q) = false, want true", dataDir, tc.path)
			}
			if !scratch.IsPathUnderRoot(rootFromPkg, tc.path) {
				t.Errorf("scratch.IsPathUnderRoot(%q, %q) = false, want true", rootFromPkg, tc.path)
			}
			err := scratch.ValidateWorkspaceDir(dataDir, tc.path)
			if !errors.Is(err, scratch.ErrScratchPath) {
				t.Errorf("ValidateWorkspaceDir(%q, %q) = %v, want ErrScratchPath", dataDir, tc.path, err)
			}
		})
	}

	allowedPaths := []struct {
		name string
		path string
	}{
		{name: "sibling_scratch_other", path: siblingDir},
		{name: "data_dir_parent", path: dataDir},
		{name: "separate_workspace", path: workspaceDir},
		{name: "nonexistent_workspace", path: filepath.Join(workspaceDir, "future-project")},
	}

	for _, tc := range allowedPaths {
		t.Run("allows_"+tc.name, func(t *testing.T) {
			if st.IsScratchPath(tc.path) {
				t.Errorf("st.IsScratchPath(%q) = true, want false", tc.path)
			}
			if scratch.IsScratchPath(dataDir, tc.path) {
				t.Errorf("scratch.IsScratchPath(%q, %q) = true, want false", dataDir, tc.path)
			}
			if scratch.IsPathUnderRoot(rootFromPkg, tc.path) {
				t.Errorf("scratch.IsPathUnderRoot(%q, %q) = true, want false", rootFromPkg, tc.path)
			}
			if err := scratch.ValidateWorkspaceDir(dataDir, tc.path); err != nil {
				t.Errorf("ValidateWorkspaceDir(%q, %q) = %v, want nil", dataDir, tc.path, err)
			}
		})
	}

	t.Run("rejects_invalid_inputs", func(t *testing.T) {
		if err := scratch.ValidateWorkspaceDir(dataDir, ""); err == nil {
			t.Error("ValidateWorkspaceDir(empty dir) = nil, want error")
		}
		if err := scratch.ValidateWorkspaceDir(dataDir, "bad\x00path"); err == nil {
			t.Error("ValidateWorkspaceDir(null dir) = nil, want error")
		}
		if err := scratch.ValidateWorkspaceDir("", workspaceDir); err == nil {
			t.Error("ValidateWorkspaceDir(empty dataDir) = nil, want error")
		}
		if scratch.IsPathUnderRoot("", workspaceDir) {
			t.Error("IsPathUnderRoot(empty root) = true, want false")
		}
		if scratch.IsPathUnderRoot(rootFromPkg, "") {
			t.Error("IsPathUnderRoot(empty dir) = true, want false")
		}
	})

	t.Run("rejects_symlink_pointing_into_scratch", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("symlink creation requires elevated privileges on Windows")
		}
		linkDir := filepath.Join(workspaceDir, "link-to-scratch")
		if err := os.Symlink(namedSession, linkDir); err != nil {
			t.Fatalf("symlink to scratch: %v", err)
		}
		if !st.IsScratchPath(linkDir) {
			t.Errorf("st.IsScratchPath(%q) = false, want true", linkDir)
		}
		if !st.IsScratchPath(filepath.Join(linkDir, "future-child")) {
			t.Errorf("st.IsScratchPath(symlink child) = false, want true")
		}
		if err := scratch.ValidateWorkspaceDir(dataDir, linkDir); !errors.Is(err, scratch.ErrScratchPath) {
			t.Errorf("ValidateWorkspaceDir(symlink) = %v, want ErrScratchPath", err)
		}

		// Dangling symlink targeting a not-yet-created path inside scratch.
		danglingLink := filepath.Join(workspaceDir, "dangling-to-scratch")
		if err := os.Symlink(filepath.Join(rootFromPkg, "uncreated-session"), danglingLink); err != nil {
			t.Fatalf("dangling symlink to scratch: %v", err)
		}
		if !st.IsScratchPath(danglingLink) {
			t.Errorf("st.IsScratchPath(dangling symlink) = false, want true")
		}
		if err := scratch.ValidateWorkspaceDir(dataDir, danglingLink); !errors.Is(err, scratch.ErrScratchPath) {
			t.Errorf("ValidateWorkspaceDir(dangling symlink) = %v, want ErrScratchPath", err)
		}

		// Relative dangling symlink targeting a not-yet-created path inside scratch.
		relDangling := filepath.Join(workspaceDir, "rel-dangling-to-scratch")
		relTarget, rerr := filepath.Rel(workspaceDir, filepath.Join(rootFromPkg, "future-rel-session"))
		if rerr != nil {
			t.Fatalf("filepath.Rel: %v", rerr)
		}
		if err := os.Symlink(relTarget, relDangling); err != nil {
			t.Fatalf("relative dangling symlink: %v", err)
		}
		if err := scratch.ValidateWorkspaceDir(dataDir, filepath.Join(relDangling, "nested")); !errors.Is(err, scratch.ErrScratchPath) {
			t.Errorf("ValidateWorkspaceDir(rel dangling symlink) = %v, want ErrScratchPath", err)
		}
	})
}

func TestStorePruningMIMEAndSchemeBoundaries(t *testing.T) {
	isolateTestEnv(t)

	// Scheme character boundaries: [a-z][a-z0-9+.-]* accepted; outside neighbors rejected.
	for _, good := range []string{"a", "z", "a09+-."} {
		if _, err := scratch.NewStore(scratch.Options{DataDir: t.TempDir(), AppScheme: good}); err != nil {
			t.Errorf("NewStore(AppScheme=%q) = %v, want nil", good, err)
		}
	}
	for _, bad := range []string{"", "0app", "@app", "[app", "{app", "app_bad", "app/bad"} {
		if _, err := scratch.NewStore(scratch.Options{DataDir: t.TempDir(), AppScheme: bad}); !errors.Is(err, scratch.ErrInvalidScheme) {
			t.Errorf("NewStore(AppScheme=%q) = %v, want ErrInvalidScheme", bad, err)
		}
	}

	// Restarted store prunes pre-existing on-disk sessions by directory mtime strictly beyond TTL,
	// preserving sessions at exact TTL boundary (now.Sub(createdAt) == ttl).
	dataDir := t.TempDir()
	now := time.Date(2026, 4, 10, 12, 0, 0, 0, time.UTC)
	st, err := scratch.NewStore(scratch.Options{
		DataDir:     dataDir,
		AppScheme:   "demo",
		TTL:         time.Hour,
		MaxSessions: 2,
		Clock:       func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	exactSessionDir := filepath.Join(st.BaseDir(), "exact_ttl_session_01")
	expiredSessionDir := filepath.Join(st.BaseDir(), "expired_ttl_sess_01")
	for _, d := range []string{exactSessionDir, expiredSessionDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chtimes(exactSessionDir, now.Add(-time.Hour), now.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	expiredAt := now.Add(-time.Hour - time.Second)
	if err := os.Chtimes(expiredSessionDir, expiredAt, expiredAt); err != nil {
		t.Fatal(err)
	}
	pruned, err := st.Prune()
	if err != nil {
		t.Fatalf("Prune() error: %v", err)
	}
	if pruned != 1 {
		t.Fatalf("Prune() = %d, want 1 (expired pruned, exact TTL kept)", pruned)
	}
	if _, err := os.Stat(exactSessionDir); err != nil {
		t.Fatalf("exact-TTL session was unexpectedly pruned: %v", err)
	}
	if _, err := os.Stat(expiredSessionDir); !os.IsNotExist(err) {
		t.Fatalf("expired session still exists: %v", err)
	}

	// RegisterResourceTemplate: empty template name defaults cleanly, +json/+xml/charset=utf-8
	// serve as Text, binary serves as Blob, and missing files return error.
	sess, err := st.NewSession()
	if err != nil {
		t.Fatal(err)
	}
	metaJSON, err := st.WriteFile(sess.ID, "payload.vnd", []byte(`{"k":1}`), "application/vnd.api+json")
	if err != nil {
		t.Fatal(err)
	}
	metaXML, err := st.WriteFile(sess.ID, "feed.atom", []byte(`<a/>`), "application/atom+xml")
	if err != nil {
		t.Fatal(err)
	}
	metaCharset, err := st.WriteFile(sess.ID, "custom.dat", []byte("hello"), "application/x-custom; charset=utf-8")
	if err != nil {
		t.Fatal(err)
	}
	metaBin, err := st.WriteFile(sess.ID, "raw.bin", []byte{0x01, 0x02}, "application/octet-stream")
	if err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	srv := mcp.NewServer(&mcp.Implementation{Name: "scratch-edge", Version: "0.1.0"}, nil)
	if err := st.RegisterResourceTemplate(srv, "", "Scratch files"); err != nil {
		t.Fatalf("RegisterResourceTemplate(empty name) error: %v", err)
	}
	t1, t2 := mcp.NewInMemoryTransports()
	ss, err := srv.Connect(ctx, t1, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ss.Close()
	client := mcp.NewClient(&mcp.Implementation{Name: "scratch-edge-client", Version: "0.1.0"}, nil)
	cs, err := client.Connect(ctx, t2, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()

	for _, meta := range []scratch.FileMeta{metaJSON, metaXML, metaCharset} {
		res, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: meta.URI})
		if err != nil {
			t.Fatalf("ReadResource(%s) error: %v", meta.URI, err)
		}
		if len(res.Contents) != 1 || res.Contents[0].Text == "" || len(res.Contents[0].Blob) != 0 {
			t.Fatalf("ReadResource(%s) = %#v, want Text content", meta.URI, res.Contents)
		}
	}
	binRes, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: metaBin.URI})
	if err != nil {
		t.Fatalf("ReadResource(binary) error: %v", err)
	}
	if len(binRes.Contents) != 1 || !bytes.Equal(binRes.Contents[0].Blob, []byte{0x01, 0x02}) || binRes.Contents[0].Text != "" {
		t.Fatalf("ReadResource(binary) = %#v, want Blob [1 2]", binRes.Contents)
	}
	missingURI, err := st.URI(sess.ID, "does-not-exist.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: missingURI}); err == nil {
		t.Fatal("ReadResource(missing) = nil, want resource-not-found error")
	}
}
