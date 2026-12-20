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

package auth

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
)

// SetupCLIConfig configures the authentication setup CLI.
type SetupCLIConfig struct {
	PluginName     string
	Store          *Store
	Stdout, Stderr io.Writer
}

// RunSetupCLI executes setup subcommand flags against cfg.Store without printing
// secrets or mutating process environment variables.
func RunSetupCLI(ctx context.Context, args []string, cfg SetupCLIConfig) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if cfg.Store == nil {
		return errors.New("setup cli: Store is required")
	}

	stdout := cfg.Stdout
	if stdout == nil {
		stdout = os.Stdout
	}
	stderr := cfg.Stderr
	if stderr == nil {
		stderr = os.Stderr
	}
	pluginName := strings.TrimSpace(cfg.PluginName)
	if pluginName == "" {
		pluginName = "plugin"
	}

	fs := flag.NewFlagSet(fmt.Sprintf("%s setup auth", pluginName), flag.ContinueOnError)
	fs.SetOutput(stderr)

	showPath := fs.Bool("path", false, "Print the exact path to the authentication .env file")
	check := fs.Bool("check", false, "Check authentication status without printing secrets")
	initFile := fs.Bool("init", false, "Initialize the authentication .env file if missing")
	enterprise := fs.String("enterprise", "", "Configure Gemini Enterprise with the given Google Cloud project ID")
	location := fs.String("location", "global", "Google Cloud location for --enterprise (default \"global\")")

	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}

	actions := 0
	if *showPath {
		actions++
	}
	if *check {
		actions++
	}
	if *initFile {
		actions++
	}
	if strings.TrimSpace(*enterprise) != "" {
		actions++
	}

	if actions == 0 {
		fs.Usage()
		return errors.New("specify one of --path, --check, --init, or --enterprise")
	}
	if actions > 1 {
		return errors.New("specify only one of --path, --check, --init, or --enterprise at a time")
	}

	switch {
	case *showPath:
		_, err := fmt.Fprintln(stdout, cfg.Store.EnvPath())
		return err

	case *initFile:
		if err := cfg.Store.InitEnvFile(); err != nil {
			return err
		}
		_, err := fmt.Fprintf(stdout, "Initialized %s\n", cfg.Store.EnvPath())
		return err

	case *check:
		if _, err := cfg.Store.Reload(); err != nil {
			return err
		}
		payload := cfg.Store.Settings()
		status := payload.Auth
		_, _ = fmt.Fprintf(stdout, "Env file:   %s (exists: %t)\n", payload.EnvPath, payload.EnvExists)
		_, _ = fmt.Fprintf(stdout, "Backend:    %s\n", status.Backend)
		_, _ = fmt.Fprintf(stdout, "Configured: %t\n", status.Configured)
		if status.Project != "" {
			_, _ = fmt.Fprintf(stdout, "Project:    %s\n", status.Project)
		}
		if status.Location != "" {
			_, _ = fmt.Fprintf(stdout, "Location:   %s\n", status.Location)
		}
		_, _ = fmt.Fprintf(stdout, "Detail:     %s\n", status.Detail)
		if !status.Configured {
			return errors.New(status.Detail)
		}
		return nil

	case strings.TrimSpace(*enterprise) != "":
		payload, err := cfg.Store.ConfigureEnterprise(*enterprise, *location)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(stdout, "Saved Gemini Enterprise configuration (%s / %s) to %s\n",
			payload.Auth.Project, payload.Auth.Location, payload.EnvPath)
		return err
	}

	return nil
}
