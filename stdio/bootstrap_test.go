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

package stdio

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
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

func fakeEnv(values map[string]string) func(string) string {
	return func(key string) string {
		return values[key]
	}
}

func TestIsUnexpandedPlaceholder(t *testing.T) {
	isolateTestEnv(t)

	cases := []struct {
		input string
		want  bool
	}{
		{input: "${PLUGIN_DATA}", want: true},
		{input: "${PLUGIN_ROOT}/bin", want: true},
		{input: "/var/lib/${PLUGIN_DATA}/db", want: true},
		{input: "${} ${PLUGIN_DATA}", want: true},
		{input: "${}${PLUGIN_DATA}", want: true},
		{input: "", want: false},
		{input: "/tmp/plugin-data", want: false},
		{input: "${}", want: false},
		{input: "${unclosed", want: false},
		{input: "$PLUGIN_DATA", want: false},
	}

	for _, tc := range cases {
		if got := IsUnexpandedPlaceholder(tc.input); got != tc.want {
			t.Errorf("IsUnexpandedPlaceholder(%q) = %v, want %v", tc.input, got, tc.want)
		}
	}
}

func TestParse_VersionFlag(t *testing.T) {
	isolateTestEnv(t)

	for _, flag := range []string{"--version", "-version"} {
		t.Run(flag, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			rt, err := Parse(Config{
				Name:           "example-mcp",
				Version:        "v1.2.3",
				Args:           []string{flag},
				Getenv:         fakeEnv(nil),
				Stdout:         &stdout,
				Stderr:         &stderr,
				RequireDataDir: true,
			})
			if err != nil {
				t.Fatalf("Parse failed: %v", err)
			}
			if !rt.VersionOnly {
				t.Fatal("expected VersionOnly=true")
			}
			if got := stdout.String(); got != "example-mcp v1.2.3\n" {
				t.Fatalf("stdout = %q, want %q", got, "example-mcp v1.2.3\n")
			}
			if stderr.Len() != 0 {
				t.Fatalf("expected empty stderr, got %q", stderr.String())
			}
			if rt.Logger == nil {
				t.Fatal("expected non-nil Logger even when VersionOnly=true")
			}
		})
	}
}

func TestParse_DataDirPrecedenceAndFallback(t *testing.T) {
	isolateTestEnv(t)

	flagPath := filepath.Join("tmp", "from-flag")
	envPath := filepath.Join("tmp", "from-env")

	t.Run("flag space syntax overrides PLUGIN_DATA", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Args:   []string{"--data-dir", flagPath},
			Getenv: fakeEnv(map[string]string{"PLUGIN_DATA": envPath}),
			Stdout: &stdout,
			Stderr: &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if rt.DataDir != filepath.Clean(flagPath) {
			t.Fatalf("DataDir = %q, want %q", rt.DataDir, filepath.Clean(flagPath))
		}
	})

	t.Run("flag equals syntax overrides unexpanded PLUGIN_DATA", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Args:   []string{"--data-dir=" + flagPath},
			Getenv: fakeEnv(map[string]string{"PLUGIN_DATA": "${PLUGIN_DATA}"}),
			Stdout: &stdout,
			Stderr: &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if rt.DataDir != filepath.Clean(flagPath) {
			t.Fatalf("DataDir = %q, want %q", rt.DataDir, filepath.Clean(flagPath))
		}
	})

	t.Run("falls back to PLUGIN_DATA when flag omitted", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Args:   []string{},
			Getenv: fakeEnv(map[string]string{"PLUGIN_DATA": envPath}),
			Stdout: &stdout,
			Stderr: &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if rt.DataDir != filepath.Clean(envPath) {
			t.Fatalf("DataDir = %q, want %q", rt.DataDir, filepath.Clean(envPath))
		}
	})

	t.Run("RequireDataDir fails when both missing", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		_, err := Parse(Config{
			Args:           []string{},
			Getenv:         fakeEnv(nil),
			Stdout:         &stdout,
			Stderr:         &stderr,
			RequireDataDir: true,
		})
		if !errors.Is(err, ErrMissingDataDir) {
			t.Fatalf("got err %v, want ErrMissingDataDir", err)
		}
	})
}

func TestParse_RejectsUnexpandedPlaceholders(t *testing.T) {
	isolateTestEnv(t)

	t.Run("rejects literal placeholder in --data-dir flag", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		_, err := Parse(Config{
			Args:   []string{"--data-dir", "${PLUGIN_DATA}"},
			Getenv: fakeEnv(nil),
			Stdout: &stdout,
			Stderr: &stderr,
		})
		if !errors.Is(err, ErrUnexpandedPlaceholder) {
			t.Fatalf("got err %v, want ErrUnexpandedPlaceholder", err)
		}
	})

	t.Run("rejects literal placeholder in --data-dir= syntax", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		_, err := Parse(Config{
			Args:   []string{"--data-dir=${PLUGIN_DATA}/state"},
			Getenv: fakeEnv(nil),
			Stdout: &stdout,
			Stderr: &stderr,
		})
		if !errors.Is(err, ErrUnexpandedPlaceholder) {
			t.Fatalf("got err %v, want ErrUnexpandedPlaceholder", err)
		}
	})

	t.Run("rejects literal placeholder in PLUGIN_DATA env", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		_, err := Parse(Config{
			Args:   []string{},
			Getenv: fakeEnv(map[string]string{"PLUGIN_DATA": "${PLUGIN_DATA}"}),
			Stdout: &stdout,
			Stderr: &stderr,
		})
		if !errors.Is(err, ErrUnexpandedPlaceholder) {
			t.Fatalf("got err %v, want ErrUnexpandedPlaceholder", err)
		}
	})

	t.Run("rejects missing or empty --data-dir values", func(t *testing.T) {
		for _, args := range [][]string{
			{"--data-dir"},
			{"--data-dir="},
			{"--data-dir", "   "},
		} {
			var stdout, stderr bytes.Buffer
			if _, err := Parse(Config{
				Args:   args,
				Getenv: fakeEnv(nil),
				Stdout: &stdout,
				Stderr: &stderr,
			}); err == nil {
				t.Errorf("Parse(%v) succeeded, want error", args)
			}
		}
	})
}

func TestParse_LoggerWritesStrictlyToStderr(t *testing.T) {
	isolateTestEnv(t)

	var stdout, stderr bytes.Buffer
	rt, err := Parse(Config{
		Args:     []string{},
		Getenv:   fakeEnv(nil),
		Stdout:   &stdout,
		Stderr:   &stderr,
		LogLevel: slog.LevelDebug,
	})
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	rt.Logger.Debug("debug-line", "component", "stdio")
	rt.Logger.Info("server ready", "transport", "stdio")

	if stdout.Len() != 0 {
		t.Fatalf("logger polluted stdout with %d bytes: %q", stdout.Len(), stdout.String())
	}
	gotStderr := stderr.String()
	if !strings.Contains(gotStderr, "debug-line") || !strings.Contains(gotStderr, "server ready") {
		t.Fatalf("expected structured logs on stderr, got %q", gotStderr)
	}
}

func TestParse_RemainingArgsPassthrough(t *testing.T) {
	isolateTestEnv(t)

	dataPath := filepath.Join("var", "data")
	var stdout, stderr bytes.Buffer
	rt, err := Parse(Config{
		Args:   []string{"setup", "auth", "--data-dir", dataPath, "--check", "--", "--version"},
		Getenv: fakeEnv(nil),
		Stdout: &stdout,
		Stderr: &stderr,
	})
	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}
	if rt.VersionOnly {
		t.Fatal("expected --version after -- not to trigger VersionOnly")
	}
	if rt.DataDir != filepath.Clean(dataPath) {
		t.Fatalf("DataDir = %q, want %q", rt.DataDir, filepath.Clean(dataPath))
	}
	want := []string{"setup", "auth", "--check", "--", "--version"}
	if !slices.Equal(rt.RemainingArgs, want) {
		t.Fatalf("RemainingArgs = %v, want %v", rt.RemainingArgs, want)
	}
}

func TestSignalContext_Cancellation(t *testing.T) {
	isolateTestEnv(t)

	parent, cancelParent := context.WithCancel(context.Background())
	ctx, stop := SignalContext(parent)
	defer stop()

	select {
	case <-ctx.Done():
		t.Fatal("SignalContext cancelled prematurely")
	default:
	}

	cancelParent()
	select {
	case <-ctx.Done():
	default:
		<-ctx.Done()
	}
	if !errors.Is(ctx.Err(), context.Canceled) {
		t.Fatalf("got err %v, want context.Canceled", ctx.Err())
	}
}

func TestParse_EmptyArgsIgnoresOSArgs(t *testing.T) {
	isolateTestEnv(t)
	origArgs := os.Args
	defer func() { os.Args = origArgs }()

	os.Args = []string{"test-bin", "--version", "--data-dir", "/from-os-args", "-test.v"}

	t.Run("non-nil empty Args ignores os.Args", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Name:    "demo",
			Version: "v1.0.0",
			Args:    []string{},
			Getenv:  fakeEnv(nil),
			Stdout:  &stdout,
			Stderr:  &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if rt.VersionOnly {
			t.Fatal("expected VersionOnly=false when Args is non-nil empty slice")
		}
		if rt.DataDir != "" {
			t.Fatalf("DataDir = %q, want empty", rt.DataDir)
		}
		if len(rt.RemainingArgs) != 0 {
			t.Fatalf("RemainingArgs = %v, want empty", rt.RemainingArgs)
		}
		if stdout.Len() != 0 {
			t.Fatalf("unexpected stdout: %q", stdout.String())
		}
	})

	t.Run("nil Args falls back to os.Args[1:]", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Name:    "demo",
			Version: "v1.0.0",
			Args:    nil,
			Getenv:  fakeEnv(nil),
			Stdout:  &stdout,
			Stderr:  &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if !rt.VersionOnly {
			t.Fatal("expected VersionOnly=true from os.Args[1:]")
		}
		if !slices.Equal(rt.RemainingArgs, []string{"-test.v"}) {
			t.Fatalf("RemainingArgs = %v, want [-test.v]", rt.RemainingArgs)
		}
	})
}

func TestParse_Subcommand(t *testing.T) {
	isolateTestEnv(t)

	dataPath := filepath.Join("tmp", "state")

	t.Run("skips matching leading subcommand before flags", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Name:       "demo",
			Version:    "v1.0.0",
			Subcommand: "mcp",
			Args:       []string{"mcp", "--data-dir", dataPath, "--extra"},
			Getenv:     fakeEnv(nil),
			Stdout:     &stdout,
			Stderr:     &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if rt.DataDir != filepath.Clean(dataPath) {
			t.Fatalf("DataDir = %q, want %q", rt.DataDir, filepath.Clean(dataPath))
		}
		if !slices.Equal(rt.RemainingArgs, []string{"--extra"}) {
			t.Fatalf("RemainingArgs = %v, want [--extra]", rt.RemainingArgs)
		}
	})

	t.Run("skips matching leading subcommand before --version", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Name:       "demo",
			Version:    "v1.0.0",
			Subcommand: "mcp",
			Args:       []string{"mcp", "--version"},
			Getenv:     fakeEnv(nil),
			Stdout:     &stdout,
			Stderr:     &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if !rt.VersionOnly {
			t.Fatal("expected VersionOnly=true")
		}
		if len(rt.RemainingArgs) != 0 {
			t.Fatalf("RemainingArgs = %v, want empty", rt.RemainingArgs)
		}
	})

	t.Run("leaves non-matching first arg intact", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Name:       "demo",
			Version:    "v1.0.0",
			Subcommand: "mcp",
			Args:       []string{"setup", "--data-dir", dataPath},
			Getenv:     fakeEnv(nil),
			Stdout:     &stdout,
			Stderr:     &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if rt.DataDir != filepath.Clean(dataPath) {
			t.Fatalf("DataDir = %q, want %q", rt.DataDir, filepath.Clean(dataPath))
		}
		if !slices.Equal(rt.RemainingArgs, []string{"setup"}) {
			t.Fatalf("RemainingArgs = %v, want [setup]", rt.RemainingArgs)
		}
	})

	t.Run("handles empty args with Subcommand configured", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		rt, err := Parse(Config{
			Name:       "demo",
			Version:    "v1.0.0",
			Subcommand: "mcp",
			Args:       []string{},
			Getenv:     fakeEnv(nil),
			Stdout:     &stdout,
			Stderr:     &stderr,
		})
		if err != nil {
			t.Fatalf("Parse failed: %v", err)
		}
		if len(rt.RemainingArgs) != 0 {
			t.Fatalf("RemainingArgs = %v, want empty", rt.RemainingArgs)
		}
	})
}

func TestParse_UnderscoreDataDirFlags(t *testing.T) {
	isolateTestEnv(t)

	flagPath := filepath.Join("tmp", "underscore-flag")
	envPath := filepath.Join("tmp", "from-env")

	t.Run("accepts all --data_dir and -data_dir forms with precedence over PLUGIN_DATA", func(t *testing.T) {
		cases := []struct {
			name string
			args []string
			env  string
		}{
			{name: "--data_dir space", args: []string{"--data_dir", flagPath}, env: envPath},
			{name: "--data_dir equals", args: []string{"--data_dir=" + flagPath}, env: "${PLUGIN_DATA}"},
			{name: "-data_dir space", args: []string{"-data_dir", flagPath}, env: envPath},
			{name: "-data_dir equals", args: []string{"-data_dir=" + flagPath}, env: "${PLUGIN_DATA}"},
			{name: "-data-dir space", args: []string{"-data-dir", flagPath}, env: envPath},
			{name: "-data-dir equals", args: []string{"-data-dir=" + flagPath}, env: "${PLUGIN_DATA}"},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				var stdout, stderr bytes.Buffer
				rt, err := Parse(Config{
					Args:   tc.args,
					Getenv: fakeEnv(map[string]string{"PLUGIN_DATA": tc.env}),
					Stdout: &stdout,
					Stderr: &stderr,
				})
				if err != nil {
					t.Fatalf("Parse(%v) failed: %v", tc.args, err)
				}
				if rt.DataDir != filepath.Clean(flagPath) {
					t.Fatalf("DataDir = %q, want %q", rt.DataDir, filepath.Clean(flagPath))
				}
			})
		}
	})

	t.Run("rejects missing or empty --data_dir and -data_dir values", func(t *testing.T) {
		for _, args := range [][]string{
			{"--data_dir"},
			{"--data_dir="},
			{"--data_dir", "   "},
			{"-data_dir"},
			{"-data_dir="},
			{"-data_dir", "   "},
		} {
			var stdout, stderr bytes.Buffer
			if _, err := Parse(Config{
				Args:   args,
				Getenv: fakeEnv(nil),
				Stdout: &stdout,
				Stderr: &stderr,
			}); err == nil {
				t.Errorf("Parse(%v) succeeded, want error", args)
			}
		}
	})

	t.Run("rejects unexpanded placeholders in --data_dir and -data_dir", func(t *testing.T) {
		for _, args := range [][]string{
			{"--data_dir", "${PLUGIN_DATA}"},
			{"--data_dir=${PLUGIN_DATA}/state"},
			{"-data_dir", "${PLUGIN_DATA}"},
			{"-data_dir=${PLUGIN_DATA}/state"},
		} {
			var stdout, stderr bytes.Buffer
			_, err := Parse(Config{
				Args:   args,
				Getenv: fakeEnv(nil),
				Stdout: &stdout,
				Stderr: &stderr,
			})
			if !errors.Is(err, ErrUnexpandedPlaceholder) {
				t.Errorf("Parse(%v) err = %v, want ErrUnexpandedPlaceholder", args, err)
			}
		}
	})
}
