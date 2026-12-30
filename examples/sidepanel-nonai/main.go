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

// Command sidepanel-nonai implements a runnable Non-AI Side Panel MCP App
// example using mcp-app-kit packages.
package main

import (
	"context"
	_ "embed"
	"fmt"
	"log/slog"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/danicat/mcp-app-kit/pathguard"
	"github.com/danicat/mcp-app-kit/scratch"
	"github.com/danicat/mcp-app-kit/settings"
	"github.com/danicat/mcp-app-kit/stdio"
	"github.com/danicat/mcp-app-kit/worktree"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	serverName             = "sidepanel-nonai-example"
	serverVersion          = "0.1.0"
	appName                = "Sidepanel Example"
	resourceURI            = "ui://sidepanel-nonai-example/app.html"
	scratchScheme          = "sidepanel"
	defaultScratchFileName = "notes.md"
	maxDirEntries          = 500
	maxPickerReadBytes     = 2 << 20
	initialScratchNote     = "# Scratchpad\n\nStart drafting notes here right away.\n\nUse the **Folder Switcher** in the header whenever you want to browse files in any folder under your home directory.\n"
)

//go:embed app.html
var appHTML []byte

type fileEntry struct {
	Name    string `json:"name"`
	RelPath string `json:"rel_path"`
	IsDir   bool   `json:"is_dir"`
	Size    int64  `json:"size"`
}

type openSidepanelInput struct {
	Workspace string `json:"workspace,omitempty" jsonschema:"Optional absolute path to the active workspace or linked Git worktree directory"`
	Target    string `json:"target,omitempty" jsonschema:"Optional relative file or directory path inside the workspace"`
}

type openSidepanelOutput struct {
	Workspace        string        `json:"workspace"`
	HomeDir          string        `json:"home_dir,omitempty"`
	Target           string        `json:"target,omitempty"`
	Worktree         worktree.Info `json:"worktree,omitempty"`
	Files            []fileEntry   `json:"files,omitempty"`
	ScratchSessionID string        `json:"scratch_session_id,omitempty"`
	ScratchFile      string        `json:"scratch_file,omitempty"`
	ScratchURI       string        `json:"scratch_uri,omitempty"`
	ScratchContent   string        `json:"scratch_content,omitempty"`
}

type saveScratchInput struct {
	SessionID string `json:"session_id" jsonschema:"Isolated scratch session identifier returned by open_sidepanel"`
	Name      string `json:"name,omitempty" jsonschema:"Relative scratch file name inside the session (defaults to notes.md)"`
	Content   string `json:"content" jsonschema:"Updated Markdown content to persist in the scratch session"`
}

type saveScratchOutput struct {
	File scratch.FileMeta `json:"file"`
	URI  string           `json:"uri"`
}

type selectFolderInput struct {
	Path          string `json:"path,omitempty" jsonschema:"Folder path under $HOME (empty or ~ resolves to $HOME)"`
	IncludeHidden bool   `json:"include_hidden,omitempty" jsonschema:"Include dotfiles and dot-directories when true"`
}

type selectFolderOutput struct {
	Workspace string        `json:"workspace"`
	HomeDir   string        `json:"home_dir,omitempty"`
	Worktree  worktree.Info `json:"worktree,omitempty"`
	Files     []fileEntry   `json:"files,omitempty"`
}

type getSettingsInput struct {
	Workspace string `json:"workspace,omitempty" jsonschema:"Optional bound workspace path to load local overrides"`
}

type saveSettingsInput struct {
	Scope     string         `json:"scope" jsonschema:"Preference tier: global or workspace"`
	Workspace string         `json:"workspace,omitempty" jsonschema:"Bound workspace path (required when scope is workspace)"`
	Patch     map[string]any `json:"patch" jsonschema:"Preference key/value updates (null deletes a key from that tier)"`
}

type resetSettingInput struct {
	Workspace string `json:"workspace" jsonschema:"Bound workspace path"`
	Key       string `json:"key" jsonschema:"Preference key to remove from workspace overrides"`
}

type listFilesInput struct {
	Workspace     string `json:"workspace" jsonschema:"Absolute path to the workspace directory"`
	Path          string `json:"path,omitempty" jsonschema:"Optional relative subdirectory path inside the workspace"`
	IncludeHidden bool   `json:"include_hidden,omitempty" jsonschema:"Include dotfiles and dot-directories when true"`
}

type listFilesOutput struct {
	Workspace string        `json:"workspace"`
	Path      string        `json:"path"`
	Worktree  worktree.Info `json:"worktree,omitempty"`
	Entries   []fileEntry   `json:"entries"`
}

type pickerEntry struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Kind       string `json:"kind"`
	Size       int64  `json:"size,omitempty"`
	ModifiedAt string `json:"modified_at,omitempty"`
}

type listPickerDirInput struct {
	Workspace     string `json:"workspace,omitempty" jsonschema:"Active bound workspace path (omit when unbound to browse $HOME)"`
	Dir           string `json:"dir,omitempty" jsonschema:"Optional directory path to list within the bound workspace or $HOME"`
	IncludeHidden bool   `json:"include_hidden,omitempty" jsonschema:"Include dotfiles and dot-directories when true"`
}

type listPickerDirOutput struct {
	CurrentDir string        `json:"current_dir"`
	ParentDir  string        `json:"parent_dir,omitempty"`
	RootLabel  string        `json:"root_label"`
	Entries    []pickerEntry `json:"entries"`
}

type openPickerFileInput struct {
	Workspace string `json:"workspace,omitempty" jsonschema:"Active bound workspace path (omit when unbound to open under $HOME)"`
	Path      string `json:"path" jsonschema:"File path to open within the bound workspace or $HOME"`
}

type openPickerFileOutput struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	Content string `json:"content"`
	Size    int64  `json:"size"`
}

type savePickerFileInput struct {
	Workspace string `json:"workspace,omitempty" jsonschema:"Active bound workspace path (omit when unbound to save under $HOME)"`
	Path      string `json:"path" jsonschema:"Target file path within the bound workspace or $HOME"`
	Content   string `json:"content" jsonschema:"Text content to write atomically"`
}

type savePickerFileOutput struct {
	SavedPath string `json:"saved_path"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
}

func canonicalWorkspace(dir string) (string, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", fmt.Errorf("resolve workspace path %q: %w", dir, err)
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("evaluate workspace symlinks %q: %w", dir, err)
	}
	return filepath.Clean(resolved), nil
}

func listWorkspaceDir(guard *pathguard.Guard, workspace, relPath string, includeHidden bool) (string, []fileEntry, error) {
	root, err := guard.OpenRoot(workspace)
	if err != nil {
		return "", nil, err
	}
	defer root.Close()

	cleanRel := "."
	trimmed := strings.TrimSpace(relPath)
	if trimmed != "" && trimmed != "." {
		if _, err := guard.ResolveRead(workspace, trimmed); err != nil {
			return "", nil, err
		}
		cleanRel = path.Clean(strings.ReplaceAll(trimmed, "\\", "/"))
	}

	dirFile, err := root.Open(cleanRel)
	if err != nil {
		return "", nil, fmt.Errorf("open directory %q: %w", cleanRel, err)
	}
	defer dirFile.Close()

	stat, err := dirFile.Stat()
	if err != nil {
		return "", nil, fmt.Errorf("stat directory %q: %w", cleanRel, err)
	}
	if !stat.IsDir() {
		return "", nil, fmt.Errorf("path %q is not a directory", cleanRel)
	}

	dirEntries, err := dirFile.ReadDir(-1)
	if err != nil {
		return "", nil, fmt.Errorf("read directory %q: %w", cleanRel, err)
	}

	entries := make([]fileEntry, 0, len(dirEntries))
	for _, de := range dirEntries {
		name := de.Name()
		if !includeHidden && strings.HasPrefix(name, ".") {
			continue
		}

		entryRel := name
		if cleanRel != "." {
			entryRel = path.Join(cleanRel, name)
		}
		if err := guard.ValidateLocal(entryRel); err != nil {
			continue
		}

		var size int64
		if !de.IsDir() {
			if info, infoErr := de.Info(); infoErr == nil {
				size = info.Size()
			}
		}

		entries = append(entries, fileEntry{
			Name:    name,
			RelPath: entryRel,
			IsDir:   de.IsDir(),
			Size:    size,
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	if len(entries) > maxDirEntries {
		entries = entries[:maxDirEntries]
	}

	return cleanRel, entries, nil
}

func normalizePickerBoundTarget(rawWorkspace, resolvedRoot, rawTarget string) string {
	trimmed := strings.TrimSpace(rawTarget)
	if trimmed == "" || trimmed == "." {
		return "."
	}
	if !filepath.IsAbs(trimmed) {
		return trimmed
	}
	cleanTarget := filepath.Clean(trimmed)
	if rel, err := filepath.Rel(resolvedRoot, cleanTarget); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return filepath.ToSlash(rel)
	}
	if absWS, err := filepath.Abs(rawWorkspace); err == nil {
		if rel, err := filepath.Rel(filepath.Clean(absWS), cleanTarget); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return filepath.ToSlash(rel)
		}
	}
	return trimmed
}

func resolvePickerPath(
	guard *pathguard.Guard,
	scratchStore *scratch.Store,
	workspace string,
	rawTarget string,
	forWrite bool,
	allowRoot bool,
) (resolvedRoot string, resolvedTarget string, rootLabel string, err error) {
	ws := strings.TrimSpace(workspace)
	target := strings.TrimSpace(rawTarget)
	scratchRoot := scratchStore.RootDir()

	if ws != "" {
		if err := mcpui.ValidateWorkspacePath(ws, scratchRoot); err != nil {
			return "", "", "", err
		}
		resolvedRoot, err = guard.ResolveRoot(ws)
		if err != nil {
			return "", "", "", err
		}
		if err := mcpui.ValidateWorkspacePath(resolvedRoot, scratchRoot); err != nil {
			return "", "", "", err
		}
		rootLabel = "Workspace"
		relTarget := normalizePickerBoundTarget(ws, resolvedRoot, target)
		if allowRoot && (relTarget == "" || relTarget == ".") {
			resolvedTarget = resolvedRoot
		} else if forWrite {
			resolvedTarget, err = guard.ResolveModeWrite(resolvedRoot, "", relTarget)
			if err != nil {
				return "", "", "", err
			}
		} else {
			resolvedTarget, err = guard.ResolveModeRead(resolvedRoot, "", relTarget)
			if err != nil {
				return "", "", "", err
			}
		}
	} else {
		homeDir, homeErr := os.UserHomeDir()
		if homeErr != nil {
			return "", "", "", fmt.Errorf("determine user home directory: %w", homeErr)
		}
		resolvedRoot, err = guard.ResolveRoot(homeDir)
		if err != nil {
			return "", "", "", err
		}
		rootLabel = "Home ($HOME)"
		cleanTarget := filepath.Clean(target)
		isHomeRoot := target == "" || target == "." || target == "~" || cleanTarget == resolvedRoot || cleanTarget == filepath.Clean(homeDir)
		if allowRoot && isHomeRoot {
			resolvedTarget = resolvedRoot
		} else if forWrite {
			resolvedTarget, err = guard.ResolveModeWrite("", homeDir, target)
			if err != nil {
				return "", "", "", err
			}
		} else {
			resolvedTarget, err = guard.ResolveModeRead("", homeDir, target)
			if err != nil {
				return "", "", "", err
			}
		}
	}

	if err := mcpui.ValidateWorkspacePath(resolvedTarget, scratchRoot); err != nil {
		return "", "", "", err
	}
	return resolvedRoot, resolvedTarget, rootLabel, nil
}

func listPickerDirectory(
	guard *pathguard.Guard,
	scratchStore *scratch.Store,
	workspace string,
	dir string,
	includeHidden bool,
) (listPickerDirOutput, error) {
	resolvedRoot, resolvedDir, rootLabel, err := resolvePickerPath(guard, scratchStore, workspace, dir, false, true)
	if err != nil {
		return listPickerDirOutput{}, err
	}

	root, err := guard.OpenRoot(resolvedRoot)
	if err != nil {
		return listPickerDirOutput{}, err
	}
	defer root.Close()

	relDir, err := filepath.Rel(resolvedRoot, resolvedDir)
	if err != nil {
		return listPickerDirOutput{}, fmt.Errorf("resolve relative directory: %w", err)
	}
	relDir = filepath.ToSlash(relDir)
	if relDir == "" {
		relDir = "."
	}

	dirFile, err := root.Open(relDir)
	if err != nil {
		return listPickerDirOutput{}, fmt.Errorf("open directory %q: %w", resolvedDir, err)
	}
	defer dirFile.Close()

	stat, err := dirFile.Stat()
	if err != nil {
		return listPickerDirOutput{}, fmt.Errorf("stat directory %q: %w", resolvedDir, err)
	}
	if !stat.IsDir() {
		return listPickerDirOutput{}, fmt.Errorf("path %q is not a directory", resolvedDir)
	}

	dirEntries, err := dirFile.ReadDir(-1)
	if err != nil {
		return listPickerDirOutput{}, fmt.Errorf("read directory %q: %w", resolvedDir, err)
	}

	entries := make([]pickerEntry, 0, len(dirEntries))
	for _, de := range dirEntries {
		name := de.Name()
		if !includeHidden && strings.HasPrefix(name, ".") {
			continue
		}
		entryRel := name
		if relDir != "." {
			entryRel = path.Join(relDir, name)
		}
		if err := guard.ValidateLocal(entryRel); err != nil {
			continue
		}
		entryAbs := filepath.Join(resolvedDir, name)
		if scratchStore.IsScratchPath(entryAbs) {
			continue
		}

		kind := "file"
		if de.IsDir() {
			kind = "directory"
		}
		var size int64
		var modifiedAt string
		if info, infoErr := de.Info(); infoErr == nil {
			if !de.IsDir() {
				size = info.Size()
			}
			modifiedAt = info.ModTime().UTC().Format(time.RFC3339)
		}

		entries = append(entries, pickerEntry{
			Name:       name,
			Path:       entryAbs,
			Kind:       kind,
			Size:       size,
			ModifiedAt: modifiedAt,
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		if (entries[i].Kind == "directory") != (entries[j].Kind == "directory") {
			return entries[i].Kind == "directory"
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	if len(entries) > maxDirEntries {
		entries = entries[:maxDirEntries]
	}

	parentDir := ""
	if resolvedDir != resolvedRoot {
		parentDir = filepath.Dir(resolvedDir)
	}

	return listPickerDirOutput{
		CurrentDir: resolvedDir,
		ParentDir:  parentDir,
		RootLabel:  rootLabel,
		Entries:    entries,
	}, nil
}

func newServer(
	guard *pathguard.Guard,
	scratchStore *scratch.Store,
	settingsStore *settings.Store,
	logger *slog.Logger,
) (*mcp.Server, error) {
	if guard == nil {
		return nil, fmt.Errorf("pathguard must not be nil")
	}
	if scratchStore == nil {
		return nil, fmt.Errorf("scratch store must not be nil")
	}
	if settingsStore == nil {
		return nil, fmt.Errorf("settings store must not be nil")
	}
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(os.Stderr, nil))
	}

	server := mcp.NewServer(&mcp.Implementation{
		Name:    serverName,
		Version: serverVersion,
	}, nil)

	if err := mcpui.AddUIResource(
		server,
		resourceURI,
		appName,
		appHTML,
		mcpui.ResourceMetaOptions{PrefersBorder: mcpui.Bool(false)},
	); err != nil {
		return nil, fmt.Errorf("register UI resource: %w", err)
	}

	if err := scratchStore.RegisterResourceTemplate(
		server,
		"Scratchpad",
		"Ephemeral session scratch files",
	); err != nil {
		return nil, fmt.Errorf("register scratch resource template: %w", err)
	}

	openMeta, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
		ResourceURI: resourceURI,
		Visibility:  []string{"model", "app"},
		Entrypoints: []mcpui.Entrypoint{
			{
				Type:                 "aux_pane",
				Title:                appName,
				HideFloatingComposer: true,
			},
		},
	})
	if err != nil {
		return nil, fmt.Errorf("build open_sidepanel metadata: %w", err)
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "open_sidepanel",
		Description: "Open the Sidepanel Example in the side pane. Omit workspace to launch immediately in an isolated scratchpad session, or pass workspace to open directly on an active repository or Git worktree.",
		Meta:        openMeta,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in openSidepanelInput) (*mcp.CallToolResult, openSidepanelOutput, error) {
		ws := strings.TrimSpace(in.Workspace)
		homeDir, _ := os.UserHomeDir()
		if homeDir != "" {
			if resolvedHome, err := guard.ResolveRoot(homeDir); err == nil {
				homeDir = resolvedHome
			}
		}

		if ws == "" {
			sess, err := scratchStore.NewSession()
			if err != nil {
				return mcpui.ErrorResult("create scratch session: %v", err), openSidepanelOutput{}, nil
			}
			meta, err := scratchStore.WriteFile(sess.ID, defaultScratchFileName, []byte(initialScratchNote), "text/markdown")
			if err != nil {
				return mcpui.ErrorResult("initialize scratch note: %v", err), openSidepanelOutput{}, nil
			}
			out := openSidepanelOutput{
				Workspace:        "",
				HomeDir:          homeDir,
				ScratchSessionID: sess.ID,
				ScratchFile:      meta.Name,
				ScratchURI:       meta.URI,
				ScratchContent:   initialScratchNote,
			}
			return mcpui.StructuredResult(
				fmt.Sprintf("Opened %s in scratchpad mode (%s).", appName, meta.URI),
				out,
			)
		}

		// Reject any ephemeral scratch directory before opening.
		if err := mcpui.ValidateWorkspacePath(ws, scratchStore.RootDir()); err != nil {
			return mcpui.ErrorResult("invalid workspace %q: %v", ws, err), openSidepanelOutput{}, nil
		}

		// Validate workspace via pathguard kernel-enforced root before resolving.
		root, err := guard.OpenRoot(ws)
		if err != nil {
			return mcpui.ErrorResult("invalid workspace %q: %v", ws, err), openSidepanelOutput{}, nil
		}
		_ = root.Close()

		resolvedWS, err := canonicalWorkspace(ws)
		if err != nil {
			return mcpui.ErrorResult("resolve workspace %q: %v", ws, err), openSidepanelOutput{}, nil
		}
		if err := mcpui.ValidateWorkspacePath(resolvedWS, scratchStore.RootDir()); err != nil {
			return mcpui.ErrorResult("invalid workspace %q: %v", ws, err), openSidepanelOutput{}, nil
		}

		target := strings.TrimSpace(in.Target)
		if target != "" {
			if _, err := guard.ResolveRead(resolvedWS, target); err != nil {
				return mcpui.ErrorResult("invalid target %q: %v", target, err), openSidepanelOutput{}, nil
			}
			target = path.Clean(strings.ReplaceAll(target, "\\", "/"))
		}

		wtInfo, err := worktree.Detect(ctx, resolvedWS)
		if err != nil {
			return mcpui.ErrorResult("detect git worktree for %q: %v", resolvedWS, err), openSidepanelOutput{}, nil
		}

		_, files, err := listWorkspaceDir(guard, resolvedWS, ".", false)
		if err != nil {
			return mcpui.ErrorResult("list workspace %q: %v", resolvedWS, err), openSidepanelOutput{}, nil
		}

		out := openSidepanelOutput{
			Workspace: resolvedWS,
			HomeDir:   homeDir,
			Target:    target,
			Worktree:  wtInfo,
			Files:     files,
		}
		summary := fmt.Sprintf("Opened %s for workspace %s (%d entries).", appName, resolvedWS, len(files))
		return mcpui.StructuredResult(summary, out)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_save_scratch",
		Description: "Persist Markdown scratchpad edits into the active isolated scratch session.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in saveScratchInput) (*mcp.CallToolResult, saveScratchOutput, error) {
		sessionID := strings.TrimSpace(in.SessionID)
		if sessionID == "" {
			return mcpui.ErrorResult("session_id is required"), saveScratchOutput{}, nil
		}
		name := strings.TrimSpace(in.Name)
		if name == "" {
			name = defaultScratchFileName
		}

		meta, err := scratchStore.WriteFile(sessionID, name, []byte(in.Content), "text/markdown")
		if err != nil {
			return mcpui.ErrorResult("save scratch file: %v", err), saveScratchOutput{}, nil
		}

		out := saveScratchOutput{
			File: meta,
			URI:  meta.URI,
		}
		return mcpui.StructuredResult(
			fmt.Sprintf("Saved %s (%d bytes).", meta.URI, meta.Size),
			out,
		)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_select_folder",
		Description: "Open a folder confined under $HOME for the shared Folder Switcher.",
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in selectFolderInput) (*mcp.CallToolResult, selectFolderOutput, error) {
		resolvedDir, err := guard.ResolveHomeDir("", in.Path)
		if err != nil {
			return mcpui.ErrorResult("invalid folder %q: %v", in.Path, err), selectFolderOutput{}, nil
		}
		if err := mcpui.ValidateWorkspacePath(resolvedDir, scratchStore.RootDir()); err != nil {
			return mcpui.ErrorResult("invalid folder %q: %v", in.Path, err), selectFolderOutput{}, nil
		}

		wtInfo, err := worktree.Detect(ctx, resolvedDir)
		if err != nil {
			return mcpui.ErrorResult("detect git worktree for %q: %v", resolvedDir, err), selectFolderOutput{}, nil
		}

		_, files, err := listWorkspaceDir(guard, resolvedDir, ".", in.IncludeHidden)
		if err != nil {
			return mcpui.ErrorResult("list folder %q: %v", resolvedDir, err), selectFolderOutput{}, nil
		}

		homeDir, _ := os.UserHomeDir()
		if homeDir != "" {
			if resolvedHome, err := guard.ResolveRoot(homeDir); err == nil {
				homeDir = resolvedHome
			}
		}

		out := selectFolderOutput{
			Workspace: resolvedDir,
			HomeDir:   homeDir,
			Worktree:  wtInfo,
			Files:     files,
		}
		return mcpui.StructuredResult(
			fmt.Sprintf("Selected folder %s (%d entries).", resolvedDir, len(files)),
			out,
		)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_list_files",
		Description: "List files in a validated directory inside the bound workspace.",
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in listFilesInput) (*mcp.CallToolResult, listFilesOutput, error) {
		ws := strings.TrimSpace(in.Workspace)
		if ws == "" {
			return mcpui.ErrorResult("workspace is required"), listFilesOutput{}, nil
		}

		cleanRel, entries, err := listWorkspaceDir(guard, ws, in.Path, in.IncludeHidden)
		if err != nil {
			return mcpui.ErrorResult("list files: %v", err), listFilesOutput{}, nil
		}

		resolvedWS, err := canonicalWorkspace(ws)
		if err != nil {
			return mcpui.ErrorResult("resolve workspace %q: %v", ws, err), listFilesOutput{}, nil
		}

		wtInfo, err := worktree.Detect(ctx, resolvedWS)
		if err != nil {
			return mcpui.ErrorResult("detect git worktree: %v", err), listFilesOutput{}, nil
		}

		out := listFilesOutput{
			Workspace: resolvedWS,
			Path:      cleanRel,
			Worktree:  wtInfo,
			Entries:   entries,
		}
		return mcpui.StructuredResult(
			fmt.Sprintf("Listed %d entries in %s (%s).", len(entries), cleanRel, resolvedWS),
			out,
		)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_get_settings",
		Description: "Load two-tier non-secret preferences (General + optional workspace override).",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in getSettingsInput) (*mcp.CallToolResult, settings.Snapshot, error) {
		snap, err := settingsStore.Load(in.Workspace)
		if err != nil {
			return mcpui.ErrorResult("load settings: %v", err), settings.Snapshot{}, nil
		}
		return mcpui.StructuredResult("Loaded preferences.", *snap)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_save_settings",
		Description: "Save non-secret preferences to either General (global) or This Workspace (workspace) scope.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in saveSettingsInput) (*mcp.CallToolResult, settings.Snapshot, error) {
		snap, err := settingsStore.Save(settings.Scope(strings.TrimSpace(in.Scope)), in.Workspace, in.Patch)
		if err != nil {
			return mcpui.ErrorResult("save settings: %v", err), settings.Snapshot{}, nil
		}
		return mcpui.StructuredResult("Saved preferences.", *snap)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "app_reset_workspace_setting",
		Description: "Remove a local workspace preference override so it inherits from General.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in resetSettingInput) (*mcp.CallToolResult, settings.Snapshot, error) {
		snap, err := settingsStore.ResetWorkspaceKey(in.Workspace, in.Key)
		if err != nil {
			return mcpui.ErrorResult("reset workspace setting: %v", err), settings.Snapshot{}, nil
		}
		return mcpui.StructuredResult(fmt.Sprintf("Reset %q to General preference.", in.Key), *snap)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "list_picker_dir",
		Description: "List a directory for the shared file picker, rooted in $HOME when unbound or the active workspace when bound.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in listPickerDirInput) (*mcp.CallToolResult, listPickerDirOutput, error) {
		out, err := listPickerDirectory(guard, scratchStore, in.Workspace, in.Dir, in.IncludeHidden)
		if err != nil {
			return mcpui.ErrorResult("list picker directory: %v", err), listPickerDirOutput{}, nil
		}
		return mcpui.StructuredResult(
			fmt.Sprintf("Listed %d entries in %s.", len(out.Entries), out.CurrentDir),
			out,
		)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "open_picker_file",
		Description: "Read a file selected in the shared file picker using pathguard mode-scoped read validation.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in openPickerFileInput) (*mcp.CallToolResult, openPickerFileOutput, error) {
		if strings.TrimSpace(in.Path) == "" {
			return mcpui.ErrorResult("path is required"), openPickerFileOutput{}, nil
		}
		_, resolvedTarget, _, err := resolvePickerPath(guard, scratchStore, in.Workspace, in.Path, false, false)
		if err != nil {
			return mcpui.ErrorResult("open file: %v", err), openPickerFileOutput{}, nil
		}
		info, err := os.Stat(resolvedTarget)
		if err != nil {
			return mcpui.ErrorResult("stat file %q: %v", resolvedTarget, err), openPickerFileOutput{}, nil
		}
		if info.IsDir() {
			return mcpui.ErrorResult("path %q is a directory, not a file", resolvedTarget), openPickerFileOutput{}, nil
		}
		if info.Size() > maxPickerReadBytes {
			return mcpui.ErrorResult("file %q exceeds %d byte read limit", resolvedTarget, maxPickerReadBytes), openPickerFileOutput{}, nil
		}
		data, err := os.ReadFile(resolvedTarget)
		if err != nil {
			return mcpui.ErrorResult("read file %q: %v", resolvedTarget, err), openPickerFileOutput{}, nil
		}
		out := openPickerFileOutput{
			Path:    resolvedTarget,
			Name:    filepath.Base(resolvedTarget),
			Content: string(data),
			Size:    int64(len(data)),
		}
		return mcpui.StructuredResult(
			fmt.Sprintf("Opened %s (%d bytes).", out.Path, out.Size),
			out,
		)
	})

	mcpui.AddAppTool(server, &mcp.Tool{
		Name:        "save_picker_file",
		Description: "Atomically save text content to a path chosen in the shared file picker using pathguard mode-scoped write validation.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in savePickerFileInput) (*mcp.CallToolResult, savePickerFileOutput, error) {
		if strings.TrimSpace(in.Path) == "" {
			return mcpui.ErrorResult("path is required"), savePickerFileOutput{}, nil
		}
		resolvedRoot, resolvedTarget, _, err := resolvePickerPath(guard, scratchStore, in.Workspace, in.Path, true, false)
		if err != nil {
			return mcpui.ErrorResult("save file: %v", err), savePickerFileOutput{}, nil
		}
		if resolvedTarget == resolvedRoot {
			return mcpui.ErrorResult("save path must point to a file, not the root directory"), savePickerFileOutput{}, nil
		}
		if info, statErr := os.Stat(resolvedTarget); statErr == nil && info.IsDir() {
			return mcpui.ErrorResult("save path %q is a directory", resolvedTarget), savePickerFileOutput{}, nil
		}
		data := []byte(in.Content)
		if err := pathguard.WriteFileAtomic(resolvedTarget, data, 0o600); err != nil {
			return mcpui.ErrorResult("write file %q: %v", resolvedTarget, err), savePickerFileOutput{}, nil
		}
		out := savePickerFileOutput{
			SavedPath: resolvedTarget,
			Name:      filepath.Base(resolvedTarget),
			Size:      int64(len(data)),
		}
		return mcpui.StructuredResult(
			fmt.Sprintf("Saved %s (%d bytes).", out.SavedPath, out.Size),
			out,
		)
	})

	return server, nil
}

func main() {
	rt, err := stdio.Parse(stdio.Config{
		Name:    serverName,
		Version: serverVersion,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s: %v\n", serverName, err)
		os.Exit(1)
	}
	if rt.VersionOnly {
		return
	}

	guard, err := pathguard.New(pathguard.Config{})
	if err != nil {
		rt.Logger.Error("initialize pathguard failed", "error", err)
		os.Exit(1)
	}

	scratchStore, err := scratch.NewStore(scratch.Options{
		DataDir:   rt.DataDir,
		AppScheme: scratchScheme,
		Guard:     guard,
	})
	if err != nil {
		rt.Logger.Error("initialize scratch store failed", "error", err)
		os.Exit(1)
	}

	settingsStore, err := settings.NewStore(settings.Options{
		AppName: "sidepanel-example",
		DataDir: rt.DataDir,
		Defaults: map[string]any{
			"show_hidden":    false,
			"theme":          "system",
			"toolbar_layout": "wrap",
		},
	})
	if err != nil {
		rt.Logger.Error("initialize settings store failed", "error", err)
		os.Exit(1)
	}

	server, err := newServer(guard, scratchStore, settingsStore, rt.Logger)
	if err != nil {
		rt.Logger.Error("initialize MCP server failed", "error", err)
		os.Exit(1)
	}

	ctx, stop := stdio.SignalContext(context.Background())
	defer stop()

	rt.Logger.Info("starting MCP server", "name", serverName, "version", serverVersion, "data_dir", rt.DataDir)
	if err := server.Run(ctx, &mcp.StdioTransport{}); err != nil {
		rt.Logger.Error("MCP server exited with error", "error", err)
		os.Exit(1)
	}
}
