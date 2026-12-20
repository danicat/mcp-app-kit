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

// Package auth provides an isolated, file-backed credential store, setup CLI,
// and app-only MCP settings tools with zero process-global environment mutation.
package auth

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/danicat/mcp-app-kit/pathguard"
)

// Backend identifies the active authentication backend.
type Backend string

const (
	// BackendNone indicates that no authentication backend is configured.
	BackendNone Backend = "none"
	// BackendEnterprise indicates Gemini Enterprise (Google Cloud ADC) authentication.
	BackendEnterprise Backend = "gemini_enterprise"
	// BackendAPIKey indicates Gemini API key authentication.
	BackendAPIKey Backend = "gemini_api"
)

// DefaultProbeTimeout bounds live authentication verification requests.
const DefaultProbeTimeout = 15 * time.Second

// Standard Gemini environment variable names managed in the plugin .env file.
const (
	EnvUseEnterprise = "GOOGLE_GENAI_USE_ENTERPRISE"
	EnvCloudProject  = "GOOGLE_CLOUD_PROJECT"
	EnvCloudLocation = "GOOGLE_CLOUD_LOCATION"
	EnvGeminiAPIKey  = "GEMINI_API_KEY"
	EnvGoogleAPIKey  = "GOOGLE_API_KEY"
)

// DefaultGeminiManagedKeys returns the standard set of Gemini authentication keys.
func DefaultGeminiManagedKeys() []string {
	return []string{
		EnvUseEnterprise,
		EnvCloudProject,
		EnvCloudLocation,
		EnvGeminiAPIKey,
		EnvGoogleAPIKey,
	}
}

// Status describes the current authentication configuration without exposing secrets.
type Status struct {
	Configured bool    `json:"configured"`
	Backend    Backend `json:"backend"`
	Source     string  `json:"source,omitempty"`
	Project    string  `json:"project,omitempty"`
	Location   string  `json:"location,omitempty"`
	Detail     string  `json:"detail"`
}

// SettingsPayload is the secret-free configuration snapshot returned by app settings tools.
type SettingsPayload struct {
	EnvPath   string `json:"env_path"`
	EnvExists bool   `json:"env_exists"`
	Auth      Status `json:"auth"`
}

// Provider classifies a Snapshot into a Status and performs live verification probes.
type Provider interface {
	Classify(snap Snapshot) Status
	Probe(ctx context.Context, snap Snapshot) error
}

// StaticProvider adapts plain functions into a Provider for tests and custom backends.
type StaticProvider struct {
	Classifier func(Snapshot) Status
	Prober     func(context.Context, Snapshot) error
}

// Classify delegates to Classifier or reports an unconfigured provider status.
func (p StaticProvider) Classify(snap Snapshot) Status {
	if p.Classifier == nil {
		return Status{
			Configured: false,
			Backend:    BackendNone,
			Detail:     "Authentication classifier is not configured.",
		}
	}
	return p.Classifier(snap)
}

// Probe delegates to Prober or fails fast when no prober is set.
func (p StaticProvider) Probe(ctx context.Context, snap Snapshot) error {
	if p.Prober == nil {
		return errors.New("authentication probe is not configured")
	}
	return p.Prober(ctx, snap)
}

// Snapshot is an immutable point-in-time view of managed keys loaded from .env.
type Snapshot struct {
	values   map[string]string
	provider Provider
	revision uint64
}

// NewSnapshot creates an immutable Snapshot from values and an optional Provider.
func NewSnapshot(values map[string]string, provider Provider) Snapshot {
	copied := make(map[string]string, len(values))
	for k, v := range values {
		if v != "" {
			copied[k] = v
		}
	}
	return Snapshot{
		values:   copied,
		provider: provider,
	}
}

// Get returns the value stored for key, or an empty string if absent.
func (s Snapshot) Get(key string) string {
	return s.values[key]
}

// Has reports whether key is present with a non-empty value.
func (s Snapshot) Has(key string) bool {
	return s.values[key] != ""
}

// Keys returns the sorted list of keys present in the snapshot.
func (s Snapshot) Keys() []string {
	keys := make([]string, 0, len(s.values))
	for k := range s.values {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

// Revision returns the monotonic store revision for this snapshot.
// Snapshots loaded by a Store start at 1 and increment whenever .env
// existence or any managed key value changes.
func (s Snapshot) Revision() uint64 {
	return s.revision
}

// Status returns the classified Status using the snapshot's Provider.
func (s Snapshot) Status() Status {
	if s.provider == nil {
		return Status{
			Configured: false,
			Backend:    BackendNone,
			Detail:     "Authentication provider is not configured.",
		}
	}
	return s.provider.Classify(s)
}

// ClassifyGemini classifies the standard five Gemini .env keys into a secret-free Status.
func ClassifyGemini(snap Snapshot) Status {
	useEntRaw := strings.ToLower(strings.TrimSpace(snap.Get(EnvUseEnterprise)))
	useEnt := useEntRaw == "true" || useEntRaw == "1" || useEntRaw == "yes"
	explicitNotEnt := useEntRaw == "false" || useEntRaw == "0" || useEntRaw == "no"

	project := strings.TrimSpace(snap.Get(EnvCloudProject))
	location := strings.TrimSpace(snap.Get(EnvCloudLocation))
	geminiKey := strings.TrimSpace(snap.Get(EnvGeminiAPIKey))
	googleKey := strings.TrimSpace(snap.Get(EnvGoogleAPIKey))

	if useEnt {
		if location == "" {
			location = "global"
		}
		if project == "" {
			return Status{
				Configured: false,
				Backend:    BackendEnterprise,
				Location:   location,
				Detail:     "Gemini Enterprise is enabled, but no Google Cloud project ID is set. Set GOOGLE_CLOUD_PROJECT to continue.",
			}
		}
		return Status{
			Configured: true,
			Backend:    BackendEnterprise,
			Source:     EnvCloudProject,
			Project:    project,
			Location:   location,
			Detail:     fmt.Sprintf("Gemini Enterprise configured for project %s (%s).", project, location),
		}
	}

	if geminiKey != "" {
		return Status{
			Configured: true,
			Backend:    BackendAPIKey,
			Source:     EnvGeminiAPIKey,
			Detail:     "Gemini API key configured.",
		}
	}
	if googleKey != "" {
		return Status{
			Configured: true,
			Backend:    BackendAPIKey,
			Source:     EnvGoogleAPIKey,
			Detail:     "Gemini API key configured.",
		}
	}

	if project != "" && !explicitNotEnt {
		return Status{
			Configured: false,
			Backend:    BackendNone,
			Project:    project,
			Location:   location,
			Detail:     "A Google Cloud project ID is set, but Gemini Enterprise is not enabled. Enable Gemini Enterprise or configure a Gemini API key.",
		}
	}

	return Status{
		Configured: false,
		Backend:    BackendNone,
		Detail:     "AI authentication is not configured. Configure Gemini Enterprise or set a Gemini API key.",
	}
}

// StoreOptions configures a Store backed by <DataDir>/.env.
// When ManagedKeys is empty, DefaultGeminiManagedKeys() is used.
// When EnvTemplate is non-empty, InitEnvFile writes it verbatim when creating a new .env file.
type StoreOptions struct {
	DataDir      string
	ManagedKeys  []string
	Provider     Provider
	OnReload     func(Snapshot) error
	ProbeTimeout time.Duration
	Guard        *pathguard.Guard
	EnvTemplate  string
}

// Store manages an isolated <DataDir>/.env file and concurrency-safe credential snapshots.
type Store struct {
	dataDir      string
	envPath      string
	envTemplate  string
	managedKeys  map[string]struct{}
	provider     Provider
	onReload     func(Snapshot) error
	probeTimeout time.Duration

	mu        sync.Mutex
	envExists bool
	revision  uint64
	snapshot  Snapshot
}

// NewStore validates options, guards DataDir against being inside the plugin root,
// and loads any existing managed keys from <DataDir>/.env without reading os.Environ.
func NewStore(opts StoreOptions) (*Store, error) {
	if strings.TrimSpace(opts.DataDir) == "" {
		return nil, errors.New("auth store: DataDir is required")
	}
	if opts.Provider == nil {
		return nil, errors.New("auth store: Provider is required")
	}
	if strings.IndexByte(opts.EnvTemplate, 0) >= 0 {
		return nil, errors.New("auth store: EnvTemplate must not contain NUL bytes")
	}

	managedKeys := opts.ManagedKeys
	if len(managedKeys) == 0 {
		managedKeys = DefaultGeminiManagedKeys()
	}

	managed := make(map[string]struct{}, len(managedKeys))
	for _, k := range managedKeys {
		if !isValidEnvKey(k) {
			return nil, fmt.Errorf("auth store: invalid managed key %q", k)
		}
		managed[k] = struct{}{}
	}

	absDataDir, err := filepath.Abs(opts.DataDir)
	if err != nil {
		return nil, fmt.Errorf("auth store: resolve DataDir: %w", err)
	}

	guard := opts.Guard
	if guard == nil {
		guard, err = pathguard.New(pathguard.Config{})
		if err != nil {
			return nil, fmt.Errorf("auth store: create path guard: %w", err)
		}
	}
	if err := guard.AssertNotPluginRoot(absDataDir); err != nil {
		return nil, fmt.Errorf("auth store: DataDir rejected: %w", err)
	}

	timeout := opts.ProbeTimeout
	if timeout <= 0 {
		timeout = DefaultProbeTimeout
	}

	s := &Store{
		dataDir:      absDataDir,
		envPath:      filepath.Join(absDataDir, ".env"),
		envTemplate:  opts.EnvTemplate,
		managedKeys:  managed,
		provider:     opts.Provider,
		onReload:     opts.OnReload,
		probeTimeout: timeout,
		revision:     1,
	}

	values, exists, err := s.readEnvLocked()
	if err != nil {
		return nil, fmt.Errorf("auth store: initial load: %w", err)
	}
	s.envExists = exists
	s.snapshot = Snapshot{
		values:   maps.Clone(values),
		provider: s.provider,
		revision: s.revision,
	}
	return s, nil
}

// EnvPath returns the absolute path to the store's .env file.
func (s *Store) EnvPath() string {
	return s.envPath
}

// EnvExists reports whether the store's .env file currently exists on disk.
func (s *Store) EnvExists() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	info, err := os.Stat(s.envPath)
	return err == nil && !info.IsDir()
}

// Reload re-reads managed keys from .env. When file existence or any managed
// key value changed, Reload increments Snapshot.Revision() and invokes OnReload.
func (s *Store) Reload() (Snapshot, error) {
	s.mu.Lock()
	values, exists, err := s.readEnvLocked()
	if err != nil {
		s.mu.Unlock()
		return Snapshot{}, fmt.Errorf("reload auth configuration: %w", err)
	}
	snap, changed := s.applySnapshotLocked(values, exists)
	onReload := s.onReload
	s.mu.Unlock()

	if changed && onReload != nil {
		if err := onReload(snap); err != nil {
			return snap, fmt.Errorf("auth reload hook failed: %w", err)
		}
	}
	return snap, nil
}

// Snapshot returns the latest loaded Snapshot.
func (s *Store) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshot
}

// Status returns the classified Status for the current Snapshot.
func (s *Store) Status() Status {
	return s.Snapshot().Status()
}

// Settings returns a consistent, secret-free SettingsPayload for UI and status reporting.
// When an external change to .env existence or managed key values is observed, the store
// updates its snapshot revision and invokes OnReload without holding the internal mutex.
func (s *Store) Settings() SettingsPayload {
	s.mu.Lock()
	var (
		snap    Snapshot
		changed bool
	)
	if values, exists, err := s.readEnvLocked(); err == nil {
		snap, changed = s.applySnapshotLocked(values, exists)
	}
	payload := SettingsPayload{
		EnvPath:   s.envPath,
		EnvExists: s.envExists,
		Auth:      s.snapshot.Status(),
	}
	onReload := s.onReload
	s.mu.Unlock()

	if changed && onReload != nil {
		_ = onReload(snap)
	}
	return payload
}

// InitEnvFile creates DataDir (0700) and an initial .env file (0600) if missing,
// without overwriting existing keys. When .env is created or an external change
// is observed, Snapshot.Revision() increments and OnReload is invoked.
func (s *Store) InitEnvFile() error {
	s.mu.Lock()
	if err := os.MkdirAll(s.dataDir, 0o700); err != nil {
		s.mu.Unlock()
		return fmt.Errorf("create auth data directory: %w", err)
	}
	info, err := os.Stat(s.envPath)
	var (
		snap    Snapshot
		changed bool
	)
	if err == nil {
		if info.IsDir() {
			s.mu.Unlock()
			return fmt.Errorf("auth env path %s is a directory", s.envPath)
		}
		values, exists, readErr := s.readEnvLocked()
		if readErr != nil {
			s.mu.Unlock()
			return fmt.Errorf("read auth env file: %w", readErr)
		}
		snap, changed = s.applySnapshotLocked(values, exists)
	} else if !errors.Is(err, os.ErrNotExist) {
		s.mu.Unlock()
		return fmt.Errorf("stat auth env file: %w", err)
	} else {
		tmpl := s.envTemplate
		if tmpl == "" {
			tmpl = defaultEnvHeader
		}
		if err := pathguard.WriteFileAtomic(s.envPath, []byte(tmpl), 0o600); err != nil {
			s.mu.Unlock()
			return fmt.Errorf("initialize auth env file: %w", err)
		}
		values, exists, readErr := s.readEnvLocked()
		if readErr != nil {
			s.mu.Unlock()
			return fmt.Errorf("read initialized auth env file: %w", readErr)
		}
		snap, changed = s.applySnapshotLocked(values, exists)
	}
	onReload := s.onReload
	s.mu.Unlock()

	if changed && onReload != nil {
		if err := onReload(snap); err != nil {
			return fmt.Errorf("auth reload hook failed: %w", err)
		}
	}
	return nil
}

// WriteKeys atomically updates and removes managed keys in .env while preserving
// all unmanaged lines, then reloads the store and runs OnReload.
func (s *Store) WriteKeys(updates map[string]string, removals []string) error {
	_, err := s.writeKeysAndPayload(updates, removals)
	return err
}

func (s *Store) writeKeysAndPayload(updates map[string]string, removals []string) (SettingsPayload, error) {
	for k := range updates {
		if !s.isManagedKey(k) {
			return s.Settings(), fmt.Errorf("write auth keys: key %q is not managed by this store", k)
		}
	}
	removalSet := make(map[string]struct{}, len(removals))
	for _, k := range removals {
		if !s.isManagedKey(k) {
			return s.Settings(), fmt.Errorf("write auth keys: removal key %q is not managed by this store", k)
		}
		removalSet[k] = struct{}{}
	}
	for k := range updates {
		if _, removed := removalSet[k]; removed {
			return s.Settings(), fmt.Errorf("write auth keys: key %q cannot be both updated and removed", k)
		}
	}

	s.mu.Lock()
	if err := s.writeKeysFileLocked(updates, removalSet); err != nil {
		payload := SettingsPayload{
			EnvPath:   s.envPath,
			EnvExists: s.envExists,
			Auth:      s.snapshot.Status(),
		}
		s.mu.Unlock()
		return payload, err
	}
	values, exists, err := s.readEnvLocked()
	if err != nil {
		payload := SettingsPayload{
			EnvPath:   s.envPath,
			EnvExists: s.envExists,
			Auth:      s.snapshot.Status(),
		}
		s.mu.Unlock()
		return payload, fmt.Errorf("reload auth configuration: %w", err)
	}
	snap, changed := s.applySnapshotLocked(values, exists)
	payload := SettingsPayload{
		EnvPath:   s.envPath,
		EnvExists: exists,
		Auth:      snap.Status(),
	}
	onReload := s.onReload
	s.mu.Unlock()

	if changed && onReload != nil {
		if err := onReload(snap); err != nil {
			return payload, fmt.Errorf("auth reload hook failed: %w", err)
		}
	}
	return payload, nil
}

func (s *Store) writeKeysFileLocked(updates map[string]string, removalSet map[string]struct{}) error {
	if err := os.MkdirAll(s.dataDir, 0o700); err != nil {
		return fmt.Errorf("create auth data directory: %w", err)
	}

	var existing []byte
	data, err := os.ReadFile(s.envPath)
	if err == nil {
		existing = data
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read existing auth env file: %w", err)
	}

	next, err := updateEnvFile(existing, updates, removalSet)
	if err != nil {
		return fmt.Errorf("format auth env file: %w", err)
	}

	if err := pathguard.WriteFileAtomic(s.envPath, next, 0o600); err != nil {
		return fmt.Errorf("write auth env file: %w", err)
	}
	return nil
}

// ConfigureEnterprise saves Gemini Enterprise settings without running a live probe.
func (s *Store) ConfigureEnterprise(project, location string) (SettingsPayload, error) {
	project = strings.TrimSpace(project)
	if project == "" {
		return s.Settings(), errors.New("Google Cloud project ID is required")
	}
	location = strings.TrimSpace(location)
	if location == "" {
		location = "global"
	}

	updates := map[string]string{
		EnvUseEnterprise: "true",
		EnvCloudProject:  project,
		EnvCloudLocation: location,
	}
	return s.writeKeysAndPayload(updates, nil)
}

// RefreshAndProbe reloads .env, enforces an optional expected backend, verifies
// configuration completeness, and executes a bounded Provider.Probe.
func (s *Store) RefreshAndProbe(ctx context.Context, expected Backend) (SettingsPayload, error) {
	s.mu.Lock()
	values, exists, err := s.readEnvLocked()
	if err != nil {
		payload := SettingsPayload{
			EnvPath:   s.envPath,
			EnvExists: s.envExists,
			Auth:      s.snapshot.Status(),
		}
		s.mu.Unlock()
		return payload, fmt.Errorf("reload auth configuration: %w", err)
	}
	snap, changed := s.applySnapshotLocked(values, exists)
	status := snap.Status()
	payload := SettingsPayload{
		EnvPath:   s.envPath,
		EnvExists: exists,
		Auth:      status,
	}
	onReload := s.onReload
	s.mu.Unlock()

	if changed && onReload != nil {
		if err := onReload(snap); err != nil {
			return payload, fmt.Errorf("auth reload hook failed: %w", err)
		}
	}

	if !exists {
		return payload, fmt.Errorf("authentication file not found at %s; configure authentication first", s.envPath)
	}

	if expected != "" && status.Backend != expected {
		return payload, fmt.Errorf("authentication backend mismatch: expected %q, found %q (%s)", expected, status.Backend, status.Detail)
	}
	if !status.Configured {
		return payload, errors.New(status.Detail)
	}

	probeCtx, cancel := context.WithTimeout(ctx, s.probeTimeout)
	defer cancel()

	if err := s.provider.Probe(probeCtx, snap); err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return payload, fmt.Errorf("authentication verification timed out after %s: %w", s.probeTimeout, context.DeadlineExceeded)
		}
		if errors.Is(err, context.Canceled) {
			return payload, fmt.Errorf("authentication verification canceled: %w", context.Canceled)
		}
		return payload, fmt.Errorf("authentication verification failed: %w", err)
	}
	return payload, nil
}

func (s *Store) isManagedKey(key string) bool {
	_, ok := s.managedKeys[key]
	return ok
}

func (s *Store) readEnvLocked() (map[string]string, bool, error) {
	data, err := os.ReadFile(s.envPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, false, nil
		}
		return nil, false, fmt.Errorf("read %s: %w", s.envPath, err)
	}
	values, err := parseEnvFile(data, s.managedKeys)
	if err != nil {
		return nil, false, fmt.Errorf("parse %s: %w", s.envPath, err)
	}
	return values, true, nil
}

// applySnapshotLocked updates s.snapshot and s.envExists when the loaded state
// differs from the currently cached state, incrementing s.revision monotonically.
// Caller must hold s.mu.
func (s *Store) applySnapshotLocked(values map[string]string, exists bool) (Snapshot, bool) {
	if exists == s.envExists && maps.Equal(values, s.snapshot.values) {
		return s.snapshot, false
	}
	s.revision++
	s.envExists = exists
	s.snapshot = Snapshot{
		values:   maps.Clone(values),
		provider: s.provider,
		revision: s.revision,
	}
	return s.snapshot, true
}
