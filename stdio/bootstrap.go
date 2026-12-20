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

// Package stdio provides opt-in bootstrap helpers for MCP stdio server
// entrypoints, keeping structured logs strictly on stderr and validating
// plugin data directory flags and environment variables.
package stdio

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
)

var (
	// ErrUnexpandedPlaceholder indicates a path still contains a literal
	// ${VAR} placeholder instead of a resolved value.
	ErrUnexpandedPlaceholder = errors.New("stdio: unexpanded placeholder")

	// ErrMissingDataDir indicates RequireDataDir was set but neither
	// --data-dir nor PLUGIN_DATA provided a path.
	ErrMissingDataDir = errors.New("stdio: data directory is required")
)

// Config configures stdio bootstrap parsing and logging.
type Config struct {
	Name    string
	Version string

	// Subcommand optionally names a leading CLI subcommand (such as "mcp") to
	// skip when present as the first argument before parsing --data-dir /
	// --data_dir and --version.
	Subcommand string

	// Args overrides os.Args[1:] when non-nil. Pass a non-nil empty slice
	// ([]string{}) to parse zero arguments without falling back to os.Args.
	Args           []string
	Getenv         func(string) string
	Stdout         io.Writer
	Stderr         io.Writer
	LogLevel       slog.Leveler
	RequireDataDir bool
}

// Runtime holds the parsed bootstrap state for an MCP stdio server.
type Runtime struct {
	DataDir       string
	VersionOnly   bool
	Logger        *slog.Logger
	RemainingArgs []string
}

// IsUnexpandedPlaceholder reports whether s contains a literal ${...}
// placeholder such as "${PLUGIN_DATA}" or "${PLUGIN_ROOT}".
func IsUnexpandedPlaceholder(s string) bool {
	for i := 0; i < len(s); {
		idx := strings.Index(s[i:], "${")
		if idx < 0 {
			return false
		}
		open := i + idx + 2
		end := strings.IndexByte(s[open:], '}')
		if end < 0 {
			return false
		}
		if end > 0 {
			return true
		}
		i = open + end + 1
	}
	return false
}

// ResolveDataDir resolves the plugin data directory from an explicit flag
// value and the PLUGIN_DATA environment variable. An explicit flag value takes
// precedence over envVal. Unexpanded ${...} placeholders in the selected source
// are rejected with an error wrapping ErrUnexpandedPlaceholder.
func ResolveDataDir(flagVal, envVal string) (string, error) {
	flagVal = strings.TrimSpace(flagVal)
	if flagVal != "" {
		if IsUnexpandedPlaceholder(flagVal) {
			return "", fmt.Errorf(
				"%w: --data-dir has literal placeholder %q; expand the variable or pass a resolved path",
				ErrUnexpandedPlaceholder,
				flagVal,
			)
		}
		return filepath.Clean(flagVal), nil
	}

	envVal = strings.TrimSpace(envVal)
	if envVal != "" {
		if IsUnexpandedPlaceholder(envVal) {
			return "", fmt.Errorf(
				"%w: PLUGIN_DATA has literal placeholder %q; set PLUGIN_DATA to a resolved path or pass --data-dir",
				ErrUnexpandedPlaceholder,
				envVal,
			)
		}
		return filepath.Clean(envVal), nil
	}

	return "", nil
}

// Parse parses standard stdio server flags (--version, --data-dir, --data_dir),
// resolves PLUGIN_DATA, preserves unrecognized arguments in RemainingArgs, and
// builds a structured logger targeting stderr exclusively.
func Parse(cfg Config) (*Runtime, error) {
	args := cfg.Args
	if args == nil && len(os.Args) > 1 {
		args = os.Args[1:]
	}
	if cfg.Subcommand != "" && len(args) > 0 && args[0] == cfg.Subcommand {
		args = args[1:]
	}
	getenv := cfg.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	stdout := cfg.Stdout
	if stdout == nil {
		stdout = os.Stdout
	}
	stderr := cfg.Stderr
	if stderr == nil {
		stderr = os.Stderr
	}
	level := cfg.LogLevel
	if level == nil {
		level = slog.LevelInfo
	}

	logger := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{
		Level: level,
	}))

	var (
		versionOnly bool
		flagDataDir string
		remaining   []string
	)

	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			remaining = append(remaining, args[i:]...)
			break
		}
		switch {
		case arg == "--version" || arg == "-version":
			versionOnly = true
		case isDataDirFlag(arg):
			if i+1 >= len(args) {
				return nil, fmt.Errorf("stdio: %s requires a path value", arg)
			}
			i++
			val := strings.TrimSpace(args[i])
			if val == "" {
				return nil, fmt.Errorf("stdio: %s value must not be empty", arg)
			}
			flagDataDir = val
		case isDataDirEqualsFlag(arg):
			flagName, raw, _ := strings.Cut(arg, "=")
			val := strings.TrimSpace(raw)
			if val == "" {
				return nil, fmt.Errorf("stdio: %s value must not be empty", flagName)
			}
			flagDataDir = val
		default:
			remaining = append(remaining, arg)
		}
	}

	if versionOnly {
		line := strings.TrimSpace(cfg.Name + " " + cfg.Version)
		if _, err := fmt.Fprintln(stdout, line); err != nil {
			return nil, fmt.Errorf("stdio: write version: %w", err)
		}
		return &Runtime{
			VersionOnly:   true,
			Logger:        logger,
			RemainingArgs: remaining,
		}, nil
	}

	dataDir, err := ResolveDataDir(flagDataDir, getenv("PLUGIN_DATA"))
	if err != nil {
		return nil, err
	}
	if dataDir == "" && cfg.RequireDataDir {
		return nil, fmt.Errorf("%w: pass --data-dir <path> or set PLUGIN_DATA", ErrMissingDataDir)
	}

	return &Runtime{
		DataDir:       dataDir,
		Logger:        logger,
		RemainingArgs: remaining,
	}, nil
}

// SignalContext returns a copy of parent that is cancelled when the process
// receives a shutdown signal (SIGINT or SIGTERM).
func SignalContext(parent context.Context) (context.Context, context.CancelFunc) {
	return signal.NotifyContext(parent, os.Interrupt, syscall.SIGTERM)
}

func isDataDirFlag(arg string) bool {
	return arg == "--data-dir" || arg == "-data-dir" || arg == "--data_dir" || arg == "-data_dir"
}

func isDataDirEqualsFlag(arg string) bool {
	return strings.HasPrefix(arg, "--data-dir=") ||
		strings.HasPrefix(arg, "-data-dir=") ||
		strings.HasPrefix(arg, "--data_dir=") ||
		strings.HasPrefix(arg, "-data_dir=")
}
