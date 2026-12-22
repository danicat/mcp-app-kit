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

// Command global-ai demonstrates a detached Global AI MCP App built with
// mcp-app-kit: isolated .env credential storage, terminal setup CLI,
// first-launch Configure AI support, and UI-gated cancellable background jobs.
package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"github.com/danicat/mcp-app-kit/auth"
	"github.com/danicat/mcp-app-kit/jobs"
	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/danicat/mcp-app-kit/pathguard"
	"github.com/danicat/mcp-app-kit/settings"
	"github.com/danicat/mcp-app-kit/stdio"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	serverName        = "global-ai-example"
	serverVersion     = "0.3.0"
	appResourceURI    = "ui://global-ai-example/app.html"
	defaultAIModel    = "gemini-2.5-flash"
	aiModelSettingKey = "ai_model"
	maxModelIDLength  = 256
)

//go:embed app.html
var appHTML []byte

type runConfig struct {
	Stdout     io.Writer
	Stderr     io.Writer
	Getenv     func(string) string
	PluginRoot string
	Provider   auth.Provider
}

type openGlobalAIInput struct{}

type openGlobalAIOutput struct {
	Settings    auth.SettingsPayload `json:"settings"`
	Preferences *settings.Snapshot   `json:"preferences,omitempty"`
	Jobs        []jobs.Snapshot      `json:"jobs,omitempty"`
}

type getPreferencesInput struct {
	Workspace string `json:"workspace,omitempty"`
}

type saveAIModelInput struct {
	Model     string         `json:"model,omitempty"`
	Scope     settings.Scope `json:"scope,omitempty"`
	Workspace string         `json:"workspace,omitempty"`
	Reset     bool           `json:"reset,omitempty"`
}

type saveAIModelOutput struct {
	Model       string             `json:"model"`
	Scope       settings.Scope     `json:"scope"`
	Reset       bool               `json:"reset,omitempty"`
	Preferences *settings.Snapshot `json:"preferences"`
}

type testAIModelInput struct {
	Model string `json:"model"`
}

type testAIModelOutput struct {
	OK        bool   `json:"ok"`
	Model     string `json:"model"`
	LatencyMS int64  `json:"latency_ms"`
	Message   string `json:"message"`
}

type startJobInput struct {
	Task        string `json:"task,omitempty"`
	Steps       int    `json:"steps,omitempty"`
	StepDelayMS int    `json:"step_delay_ms,omitempty"`
}

type jobStatusInput struct {
	ID string `json:"id"`
}

type listJobsInput struct{}

type listJobsOutput struct {
	Jobs []jobs.Snapshot `json:"jobs"`
}

type cancelJobInput struct {
	ID string `json:"id"`
}

// defaultAuthProvider returns a zero-cloud-SDK auth.Provider backed by
// auth.ClassifyGemini so this example compiles inside the core module without
// external cloud dependencies. Production Gemini apps can replace this with
// github.com/danicat/mcp-app-kit/auth/gemini.NewProvider().
func defaultAuthProvider() auth.Provider {
	return auth.StaticProvider{
		Classifier: auth.ClassifyGemini,
		Prober: func(ctx context.Context, snap auth.Snapshot) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			status := auth.ClassifyGemini(snap)
			if !status.Configured {
				return errors.New(status.Detail)
			}
			if status.Backend == auth.BackendAPIKey {
				key := strings.TrimSpace(snap.Get(auth.EnvGeminiAPIKey))
				if key == "" {
					key = strings.TrimSpace(snap.Get(auth.EnvGoogleAPIKey))
				}
				if key == "" || key == "<your-api-key>" {
					return errors.New("replace the placeholder GEMINI_API_KEY value before verifying")
				}
			}
			return nil
		},
	}
}

func resolveAppDataDir(explicit string) (string, error) {
	if strings.TrimSpace(explicit) != "" {
		return explicit, nil
	}
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve default data directory: %w", err)
	}
	return filepath.Join(cfgDir, serverName), nil
}

func newStore(dataDir, pluginRoot string, provider auth.Provider) (*auth.Store, error) {
	guard, err := pathguard.New(pathguard.Config{
		PluginRoot: pluginRoot,
	})
	if err != nil {
		return nil, fmt.Errorf("create path guard: %w", err)
	}
	if provider == nil {
		provider = defaultAuthProvider()
	}
	store, err := auth.NewStore(auth.StoreOptions{
		DataDir:  dataDir,
		Provider: provider,
		Guard:    guard,
	})
	if err != nil {
		return nil, fmt.Errorf("initialize auth store: %w", err)
	}
	return store, nil
}

func newSettingsStore(dataDir, pluginRoot string) (*settings.Store, error) {
	store, err := settings.NewStore(settings.Options{
		AppName:    serverName,
		DataDir:    dataDir,
		PluginRoot: pluginRoot,
		Defaults: map[string]any{
			aiModelSettingKey: defaultAIModel,
		},
	})
	if err != nil {
		return nil, fmt.Errorf("initialize settings store: %w", err)
	}
	return store, nil
}

func validateModelID(raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		return "", errors.New("model ID is required")
	}
	if len(id) > maxModelIDLength {
		return "", fmt.Errorf("model ID must be %d characters or fewer", maxModelIDLength)
	}
	for _, r := range id {
		if unicode.IsSpace(r) {
			return "", errors.New("model ID cannot contain whitespace")
		}
		if r <= 0x1f || r == 0x7f {
			return "", errors.New("model ID cannot contain control characters")
		}
	}
	if strings.ContainsAny(id, "?#") {
		return "", errors.New("model ID cannot contain '?' or '#'")
	}
	if strings.Contains(id, "..") {
		return "", errors.New("model ID cannot contain '..'")
	}
	return id, nil
}

func effectiveAIModel(snap *settings.Snapshot) string {
	if snap != nil {
		if v, ok := snap.Effective[aiModelSettingKey].(string); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return defaultAIModel
}

func newServer(serverCtx context.Context, store *auth.Store, prefStore *settings.Store, jobMgr *jobs.Manager) (*mcp.Server, error) {
	server := mcp.NewServer(&mcp.Implementation{
		Name:    serverName,
		Version: serverVersion,
	}, nil)

	if err := mcpui.AddUIResource(server, appResourceURI, "Global AI Example", appHTML, mcpui.ResourceMetaOptions{
		PrefersBorder: mcpui.Bool(false),
	}); err != nil {
		return nil, fmt.Errorf("register UI resource: %w", err)
	}

	openMeta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
		ResourceURI: appResourceURI,
		Visibility:  []string{"model", "app"},
		Entrypoints: []mcpui.Entrypoint{
			{
				Type:  "global",
				Title: "Global AI Example",
			},
		},
	})
	if err != nil {
		return nil, fmt.Errorf("build open_global_ai metadata: %w", err)
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "open_global_ai",
		Title:       "Open Global AI Example",
		Description: "Launch the full-page Global AI workspace with current authentication status and recent background jobs.",
		Meta:        openMeta,
	}, func(_ context.Context, _ *mcp.CallToolRequest, _ openGlobalAIInput) (*mcp.CallToolResult, openGlobalAIOutput, error) {
		authSettings := store.Settings()
		var prefs *settings.Snapshot
		if prefStore != nil {
			if loaded, err := prefStore.Load(""); err == nil {
				prefs = loaded
			}
		}
		recent := jobMgr.List()
		summary := "Global AI workspace opened. Configure App AI to enable AI features."
		if authSettings.Auth.Configured {
			summary = fmt.Sprintf("Global AI workspace ready (%s). %s", authSettings.Auth.Backend, authSettings.Auth.Detail)
		}
		return mcpui.StructuredResult(summary, openGlobalAIOutput{
			Settings:    authSettings,
			Preferences: prefs,
			Jobs:        recent,
		})
	})

	auth.RegisterAuthTools(server, store)

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_get_preferences",
		Title:       "Get App Preferences",
		Description: "Return the resolved two-tier non-secret preferences snapshot (defaults, global, workspace, effective).",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in getPreferencesInput) (*mcp.CallToolResult, *settings.Snapshot, error) {
		if prefStore == nil {
			return mcpui.ErrorResult("settings store is not configured"), nil, nil
		}
		snap, err := prefStore.Load(in.Workspace)
		if err != nil {
			return mcpui.ErrorResult("load preferences: %v", err), nil, nil
		}
		return mcpui.StructuredResult(fmt.Sprintf("Loaded preferences (effective model: %s).", effectiveAIModel(snap)), snap)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "save_ai_model",
		Title:       "Save App AI Model",
		Description: "Persist the App AI model ID in the two-tier settings store (global or workspace) or reset a workspace override back to General.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in saveAIModelInput) (*mcp.CallToolResult, saveAIModelOutput, error) {
		if prefStore == nil {
			return mcpui.ErrorResult("settings store is not configured"), saveAIModelOutput{}, nil
		}
		scope := in.Scope
		if scope == "" {
			if in.Reset && strings.TrimSpace(in.Workspace) != "" {
				scope = settings.ScopeWorkspace
			} else {
				scope = settings.ScopeGlobal
			}
		}
		if scope != settings.ScopeGlobal && scope != settings.ScopeWorkspace {
			return mcpui.ErrorResult("invalid scope %q (want %q or %q)", scope, settings.ScopeGlobal, settings.ScopeWorkspace), saveAIModelOutput{}, nil
		}

		if in.Reset {
			var (
				snap *settings.Snapshot
				err  error
			)
			if scope == settings.ScopeWorkspace {
				snap, err = prefStore.ResetWorkspaceKey(in.Workspace, aiModelSettingKey)
			} else {
				snap, err = prefStore.Save(settings.ScopeGlobal, in.Workspace, map[string]any{
					aiModelSettingKey: nil,
				})
			}
			if err != nil {
				return mcpui.ErrorResult("reset AI model: %v", err), saveAIModelOutput{}, nil
			}
			eff := effectiveAIModel(snap)
			return mcpui.StructuredResult(
				fmt.Sprintf("Reset AI model override for %s tier (effective: %s).", scope, eff),
				saveAIModelOutput{
					Model:       eff,
					Scope:       scope,
					Reset:       true,
					Preferences: snap,
				},
			)
		}

		model, err := validateModelID(in.Model)
		if err != nil {
			return mcpui.ErrorResult("invalid model ID: %v", err), saveAIModelOutput{}, nil
		}
		snap, err := prefStore.Save(scope, in.Workspace, map[string]any{
			aiModelSettingKey: model,
		})
		if err != nil {
			return mcpui.ErrorResult("save AI model: %v", err), saveAIModelOutput{}, nil
		}
		return mcpui.StructuredResult(
			fmt.Sprintf("Saved AI model %s for %s tier.", model, scope),
			saveAIModelOutput{
				Model:       model,
				Scope:       scope,
				Preferences: snap,
			},
		)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "test_ai_model",
		Title:       "Test App AI Model",
		Description: "Validate the exact requested App AI model ID against the active authentication backend with zero silent fallback.",
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in testAIModelInput) (*mcp.CallToolResult, testAIModelOutput, error) {
		start := time.Now()
		model, err := validateModelID(in.Model)
		if err != nil {
			return mcpui.ErrorResult("invalid model ID: %v", err), testAIModelOutput{}, nil
		}
		if store == nil {
			return mcpui.ErrorResult("authentication store is not configured"), testAIModelOutput{}, nil
		}
		authSettings := store.Settings()
		if !authSettings.Auth.Configured {
			return mcpui.ErrorResult("App AI is not configured: %s", authSettings.Auth.Detail), testAIModelOutput{}, nil
		}
		payload, err := store.RefreshAndProbe(ctx, authSettings.Auth.Backend)
		if err != nil {
			return mcpui.ErrorResult("model test failed for %s: %v", model, err), testAIModelOutput{}, nil
		}
		latencyMS := time.Since(start).Milliseconds()
		msg := fmt.Sprintf("Verified %s via %s (%d ms).", model, payload.Auth.Backend, latencyMS)
		return mcpui.StructuredResult(msg, testAIModelOutput{
			OK:        true,
			Model:     model,
			LatencyMS: latencyMS,
			Message:   msg,
		})
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_start_job",
		Title:       "Start Background Job",
		Description: "Launch a cancellable background job and return its initial snapshot.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in startJobInput) (*mcp.CallToolResult, jobs.Snapshot, error) {
		task := strings.TrimSpace(in.Task)
		if task == "" {
			task = "Workspace analysis"
		}
		steps := in.Steps
		if steps == 0 {
			steps = 6
		}
		if steps < 1 || steps > 50 {
			return mcpui.ErrorResult("steps must be between 1 and 50"), jobs.Snapshot{}, nil
		}
		delayMS := in.StepDelayMS
		if delayMS == 0 {
			delayMS = 500
		}
		if delayMS < 1 || delayMS > 5000 {
			return mcpui.ErrorResult("step_delay_ms must be between 1 and 5000"), jobs.Snapshot{}, nil
		}

		authStatus := store.Status()
		activeModel := defaultAIModel
		if prefStore != nil {
			if snap, err := prefStore.Load(""); err == nil {
				activeModel = effectiveAIModel(snap)
			}
		}
		snap, err := jobMgr.Start(serverCtx, task, func(jobCtx context.Context, rep *jobs.Reporter) (any, error) {
			rep.Logf("Started task %q (backend: %s, model: %s).", task, authStatus.Backend, activeModel)
			for step := 1; step <= steps; step++ {
				timer := time.NewTimer(time.Duration(delayMS) * time.Millisecond)
				select {
				case <-jobCtx.Done():
					timer.Stop()
					rep.Logf("Cancelled task %q during step %d/%d.", task, step, steps)
					return nil, jobCtx.Err()
				case <-timer.C:
					rep.Logf("Completed step %d/%d for %q.", step, steps, task)
				}
			}
			rep.Logf("Finished task %q.", task)
			return map[string]any{
				"task":    task,
				"steps":   steps,
				"backend": authStatus.Backend,
				"model":   activeModel,
			}, nil
		})
		if err != nil {
			return mcpui.ErrorResult("start background job: %v", err), jobs.Snapshot{}, nil
		}
		return mcpui.StructuredResult(fmt.Sprintf("Started job %s (%s).", snap.ID, snap.Kind), snap)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_list_jobs",
		Title:       "List Background Jobs",
		Description: "Return log-free summaries of all tracked background jobs ordered newest first.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, _ listJobsInput) (*mcp.CallToolResult, listJobsOutput, error) {
		allJobs := jobMgr.List()
		if allJobs == nil {
			allJobs = []jobs.Snapshot{}
		}
		return mcpui.StructuredResult(fmt.Sprintf("Tracked jobs: %d.", len(allJobs)), listJobsOutput{
			Jobs: allJobs,
		})
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_job_status",
		Title:       "Background Job Status",
		Description: "Return live state and full bounded logs for a specific job.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in jobStatusInput) (*mcp.CallToolResult, jobs.Snapshot, error) {
		id := strings.TrimSpace(in.ID)
		if id == "" {
			return mcpui.ErrorResult("job id is required"), jobs.Snapshot{}, nil
		}
		snap, ok := jobMgr.Status(id)
		if !ok {
			return mcpui.ErrorResult("job %q not found", id), jobs.Snapshot{}, nil
		}
		return mcpui.StructuredResult(fmt.Sprintf("Job %s is %s (%d log lines).", snap.ID, snap.State, len(snap.Logs)), snap)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_cancel_job",
		Title:       "Cancel Background Job",
		Description: "Cancel a running background job by ID.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in cancelJobInput) (*mcp.CallToolResult, jobs.Snapshot, error) {
		id := strings.TrimSpace(in.ID)
		if id == "" {
			return mcpui.ErrorResult("job id is required"), jobs.Snapshot{}, nil
		}
		snap, err := jobMgr.Cancel(id)
		if err != nil {
			return mcpui.ErrorResult("cancel job %q: %v", id, err), jobs.Snapshot{}, nil
		}
		return mcpui.StructuredResult(fmt.Sprintf("Cancellation requested for job %s (current state: %s).", snap.ID, snap.State), snap)
	})

	return server, nil
}

func run(ctx context.Context, args []string, cfg runConfig) error {
	rt, err := stdio.Parse(stdio.Config{
		Name:    serverName,
		Version: serverVersion,
		Args:    args,
		Getenv:  cfg.Getenv,
		Stdout:  cfg.Stdout,
		Stderr:  cfg.Stderr,
	})
	if err != nil {
		return err
	}
	if rt.VersionOnly {
		return nil
	}

	dataDir, err := resolveAppDataDir(rt.DataDir)
	if err != nil {
		return err
	}

	store, err := newStore(dataDir, cfg.PluginRoot, cfg.Provider)
	if err != nil {
		return err
	}

	if len(rt.RemainingArgs) > 0 {
		if len(rt.RemainingArgs) >= 2 && rt.RemainingArgs[0] == "setup" && rt.RemainingArgs[1] == "auth" {
			return auth.RunSetupCLI(ctx, rt.RemainingArgs[2:], auth.SetupCLIConfig{
				PluginName: serverName,
				Store:      store,
				Stdout:     cfg.Stdout,
				Stderr:     cfg.Stderr,
			})
		}
		return fmt.Errorf("unknown command %q; expected no subcommand or \"setup auth ...\"", strings.Join(rt.RemainingArgs, " "))
	}

	prefStore, err := newSettingsStore(dataDir, cfg.PluginRoot)
	if err != nil {
		return err
	}

	jobMgr := jobs.NewManager(jobs.Options{})
	defer jobMgr.Close()

	server, err := newServer(ctx, store, prefStore, jobMgr)
	if err != nil {
		return err
	}

	rt.Logger.Info("starting MCP stdio server", "name", serverName, "version", serverVersion, "data_dir", dataDir)
	if err := server.Run(ctx, &mcp.StdioTransport{}); err != nil && !errors.Is(err, context.Canceled) {
		return fmt.Errorf("serve MCP stdio: %w", err)
	}
	return nil
}

func main() {
	ctx, stop := stdio.SignalContext(context.Background())
	defer stop()

	if err := run(ctx, os.Args[1:], runConfig{}); err != nil {
		fmt.Fprintf(os.Stderr, "%s: %v\n", serverName, err)
		os.Exit(1)
	}
}
