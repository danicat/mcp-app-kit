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

// Package scratch provides isolated per-session ephemeral scratch directories
// under <DataDir>/scratch/<session-id>/, exposed natively as MCP resources and
// resource links without touching user Git repositories.
package scratch

import (
	"cmp"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/danicat/mcp-app-kit/pathguard"
)

const (
	// DefaultTTL is the default session retention window before pruning.
	DefaultTTL = 24 * time.Hour

	// DefaultMaxSessions is the default upper bound on concurrent scratch sessions.
	DefaultMaxSessions = 32

	sessionIDBytes   = 16
	minSessionIDLen  = 8
	maxSessionIDLen  = 64
	dirPerm          = 0o700
	filePerm         = 0o600
	defaultMIMEType  = "application/octet-stream"
	scratchHostLabel = "scratch"
)

var (
	// ErrInvalidSession indicates a session ID failed format or length validation.
	ErrInvalidSession = errors.New("scratch: invalid session id")

	// ErrInvalidScheme indicates an app URI scheme failed RFC 3986 validation or
	// did not match the store's configured scheme.
	ErrInvalidScheme = errors.New("scratch: invalid app scheme")

	// ErrNotFound indicates a requested session or file does not exist.
	ErrNotFound = errors.New("scratch: not found")

	// ErrScratchPath indicates a path resolves to or inside the ephemeral
	// scratch directory and cannot be used as a project workspace.
	ErrScratchPath = errors.New("scratch: path is inside scratch directory")
)

// Options configures a scratch Store.
type Options struct {
	DataDir     string
	AppScheme   string
	TTL         time.Duration
	MaxSessions int
	Clock       func() time.Time
	Guard       *pathguard.Guard
}

// Session describes an isolated per-session scratch directory.
type Session struct {
	ID        string    `json:"id"`
	Dir       string    `json:"dir"`
	CreatedAt time.Time `json:"created_at"`
}

// FileMeta describes a file stored in a scratch session.
type FileMeta struct {
	SessionID string    `json:"session_id"`
	Name      string    `json:"name"`
	URI       string    `json:"uri"`
	MIMEType  string    `json:"mime_type"`
	Size      int64     `json:"size"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Store manages isolated per-session scratch directories under
// <DataDir>/scratch/<session-id>/. All methods are safe for concurrent use.
type Store struct {
	mu          sync.Mutex
	baseDir     string
	appScheme   string
	ttl         time.Duration
	maxSessions int
	clock       func() time.Time
	guard       *pathguard.Guard

	nextSeq   uint64
	created   map[string]time.Time
	seq       map[string]uint64
	mimeTypes map[string]string
}

// NewStore validates opts and constructs a scratch Store.
func NewStore(opts Options) (*Store, error) {
	if strings.TrimSpace(opts.DataDir) == "" {
		return nil, errors.New("scratch: data directory must not be empty")
	}
	if strings.ContainsRune(opts.DataDir, 0) {
		return nil, errors.New("scratch: data directory contains null byte")
	}

	scheme, err := normalizeScheme(opts.AppScheme)
	if err != nil {
		return nil, err
	}

	if opts.TTL < 0 {
		return nil, fmt.Errorf("scratch: ttl must not be negative: %v", opts.TTL)
	}
	ttl := opts.TTL
	if ttl == 0 {
		ttl = DefaultTTL
	}

	if opts.MaxSessions < 0 {
		return nil, fmt.Errorf("scratch: max sessions must not be negative: %d", opts.MaxSessions)
	}
	maxSessions := opts.MaxSessions
	if maxSessions == 0 {
		maxSessions = DefaultMaxSessions
	}

	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}

	guard := opts.Guard
	if guard == nil {
		guard, err = pathguard.New(pathguard.Config{})
		if err != nil {
			return nil, fmt.Errorf("scratch: init pathguard: %w", err)
		}
	}

	absDataDir, err := filepath.Abs(opts.DataDir)
	if err != nil {
		return nil, fmt.Errorf("scratch: resolve data directory %q: %w", opts.DataDir, err)
	}
	baseDir := filepath.Join(absDataDir, scratchHostLabel)

	if err := guard.AssertNotPluginRoot(baseDir); err != nil {
		return nil, fmt.Errorf("scratch: %w", err)
	}

	return &Store{
		baseDir:     baseDir,
		appScheme:   scheme,
		ttl:         ttl,
		maxSessions: maxSessions,
		clock:       clock,
		guard:       guard,
		created:     make(map[string]time.Time),
		seq:         make(map[string]uint64),
		mimeTypes:   make(map[string]string),
	}, nil
}

// BaseDir returns the store's scratch root directory (<DataDir>/scratch).
func (s *Store) BaseDir() string {
	if s == nil {
		return ""
	}
	return s.baseDir
}

// RootDir returns the store's scratch root directory (<DataDir>/scratch).
func (s *Store) RootDir() string {
	if s == nil {
		return ""
	}
	return s.baseDir
}

// IsScratchPath reports whether dir resolves to this store's scratch root
// directory or any descendant inside it.
func (s *Store) IsScratchPath(dir string) bool {
	if s == nil || s.baseDir == "" {
		return false
	}
	return IsPathUnderRoot(s.baseDir, dir)
}

// RootDir returns the canonical scratch root directory (<absDataDir>/scratch)
// for dataDir.
func RootDir(dataDir string) (string, error) {
	if strings.TrimSpace(dataDir) == "" {
		return "", errors.New("scratch: data directory must not be empty")
	}
	if strings.ContainsRune(dataDir, 0) {
		return "", errors.New("scratch: data directory contains null byte")
	}
	absDataDir, err := filepath.Abs(dataDir)
	if err != nil {
		return "", fmt.Errorf("scratch: resolve data directory %q: %w", dataDir, err)
	}
	return filepath.Join(absDataDir, scratchHostLabel), nil
}

// IsPathUnderRoot reports whether dir resolves (via filepath.Abs and
// best-effort symlink resolution walking up to the deepest existing ancestor)
// to scratchRoot or any descendant inside scratchRoot.
func IsPathUnderRoot(scratchRoot, dir string) bool {
	canonRoot, ok := canonicalizePath(scratchRoot)
	if !ok {
		return false
	}
	canonDir, ok := canonicalizePath(dir)
	if !ok {
		return false
	}
	return isSameOrDescendant(canonRoot, canonDir)
}

// IsScratchPath reports whether dir resolves to <dataDir>/scratch or any
// descendant inside it.
func IsScratchPath(dataDir, dir string) bool {
	root, err := RootDir(dataDir)
	if err != nil {
		return false
	}
	return IsPathUnderRoot(root, dir)
}

// ValidateWorkspaceDir verifies that dir is non-empty, contains no null bytes,
// and does not resolve to or inside <dataDir>/scratch. Paths inside the scratch
// directory fail with an error wrapping ErrScratchPath.
func ValidateWorkspaceDir(dataDir, dir string) error {
	if strings.TrimSpace(dir) == "" {
		return errors.New("scratch: workspace directory must not be empty")
	}
	if strings.ContainsRune(dir, 0) {
		return errors.New("scratch: workspace directory contains null byte")
	}
	root, err := RootDir(dataDir)
	if err != nil {
		return err
	}
	if IsPathUnderRoot(root, dir) {
		return fmt.Errorf("%w: %q cannot be used as a workspace directory (inside %q)", ErrScratchPath, dir, root)
	}
	return nil
}

// ValidateSessionID verifies that id consists solely of URL-safe characters
// [A-Za-z0-9_-] with a length between 8 and 64 bytes (no dots or slashes).
func (s *Store) ValidateSessionID(id string) error {
	if len(id) < minSessionIDLen || len(id) > maxSessionIDLen {
		return fmt.Errorf("%w: length %d outside [%d,%d]", ErrInvalidSession, len(id), minSessionIDLen, maxSessionIDLen)
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '-' && c != '_' {
			return fmt.Errorf("%w: %q contains disallowed character %q", ErrInvalidSession, id, c)
		}
	}
	return nil
}

// NewSession creates a new isolated scratch session directory with a
// cryptographically random URL-safe ID, records its creation timestamp, and
// prunes expired sessions and sessions exceeding MaxSessions.
func (s *Store) NewSession() (Session, error) {
	if s == nil {
		return Session{}, errors.New("scratch: store is nil")
	}

	var raw [sessionIDBytes]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return Session{}, fmt.Errorf("scratch: generate session id: %w", err)
	}
	id := base64.RawURLEncoding.EncodeToString(raw[:])

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.guard.AssertNotPluginRoot(s.baseDir); err != nil {
		return Session{}, fmt.Errorf("scratch: %w", err)
	}
	if err := os.MkdirAll(s.baseDir, dirPerm); err != nil {
		return Session{}, fmt.Errorf("scratch: create base directory %q: %w", s.baseDir, err)
	}
	if _, err := s.guard.ResolveRoot(s.baseDir); err != nil {
		return Session{}, fmt.Errorf("scratch: validate base directory: %w", err)
	}

	sessionDir := filepath.Join(s.baseDir, id)
	if err := pathguard.EnsureConfined([]string{s.baseDir}, sessionDir); err != nil {
		return Session{}, fmt.Errorf("scratch: confine session directory: %w", err)
	}
	if err := s.guard.AssertNotPluginRoot(sessionDir); err != nil {
		return Session{}, fmt.Errorf("scratch: %w", err)
	}
	if err := os.Mkdir(sessionDir, dirPerm); err != nil {
		return Session{}, fmt.Errorf("scratch: create session directory %q: %w", id, err)
	}

	now := s.clock().UTC()
	_ = os.Chtimes(sessionDir, now, now)

	s.nextSeq++
	s.created[id] = now
	s.seq[id] = s.nextSeq

	if _, err := s.pruneLocked(); err != nil {
		return Session{}, fmt.Errorf("scratch: prune after creating session %q: %w", id, err)
	}

	return Session{
		ID:        id,
		Dir:       sessionDir,
		CreatedAt: now,
	}, nil
}

// WriteFile validates sessionID and name, verifies the session directory exists
// inside BaseDir, atomically writes data (mode 0600) confined via pathguard,
// and returns the resulting FileMeta with its canonical resource URI.
func (s *Store) WriteFile(sessionID, name string, data []byte, mimeType string) (FileMeta, error) {
	if s == nil {
		return FileMeta{}, errors.New("scratch: store is nil")
	}
	if err := s.ValidateSessionID(sessionID); err != nil {
		return FileMeta{}, err
	}
	slashName, err := s.validateFileName(name)
	if err != nil {
		return FileMeta{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	sessionDir, resolvedSession, err := s.resolveExistingSessionLocked(sessionID)
	if err != nil {
		return FileMeta{}, err
	}

	targetPath, err := s.guard.ResolveWrite(sessionDir, slashName)
	if err != nil {
		return FileMeta{}, fmt.Errorf("scratch: resolve write target %q: %w", slashName, err)
	}
	if err := pathguard.EnsureConfined([]string{resolvedSession}, targetPath); err != nil {
		return FileMeta{}, fmt.Errorf("scratch: target %q escapes session %q: %w", slashName, sessionID, err)
	}
	if info, statErr := os.Stat(targetPath); statErr == nil && info.IsDir() {
		return FileMeta{}, fmt.Errorf("scratch: target %q is a directory", slashName)
	}

	if parent := filepath.Dir(targetPath); parent != resolvedSession {
		if err := os.MkdirAll(parent, dirPerm); err != nil {
			return FileMeta{}, fmt.Errorf("scratch: create parent directory for %q: %w", slashName, err)
		}
	}

	if err := pathguard.WriteFileAtomic(targetPath, data, filePerm); err != nil {
		return FileMeta{}, fmt.Errorf("scratch: write %q: %w", slashName, err)
	}

	now := s.clock().UTC()
	_ = os.Chtimes(targetPath, now, now)
	if createdAt, ok := s.created[sessionID]; ok {
		_ = os.Chtimes(sessionDir, createdAt, createdAt)
	}

	mt := strings.TrimSpace(mimeType)
	if mt == "" {
		mt = inferMIMEType(slashName)
	}
	s.mimeTypes[mimeKey(sessionID, slashName)] = mt

	uri, err := s.URI(sessionID, slashName)
	if err != nil {
		return FileMeta{}, err
	}

	return FileMeta{
		SessionID: sessionID,
		Name:      slashName,
		URI:       uri,
		MIMEType:  mt,
		Size:      int64(len(data)),
		UpdatedAt: now,
	}, nil
}

// ReadFile validates sessionID and name, opens the session directory via
// pathguard.OpenRoot (*os.Root), and reads the file strictly inside it.
// Missing sessions or files return an error wrapping ErrNotFound.
func (s *Store) ReadFile(sessionID, name string) ([]byte, FileMeta, error) {
	if s == nil {
		return nil, FileMeta{}, errors.New("scratch: store is nil")
	}
	if err := s.ValidateSessionID(sessionID); err != nil {
		return nil, FileMeta{}, err
	}
	slashName, err := s.validateFileName(name)
	if err != nil {
		return nil, FileMeta{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	sessionDir, _, err := s.resolveExistingSessionLocked(sessionID)
	if err != nil {
		return nil, FileMeta{}, err
	}

	if _, err := s.guard.ResolveRead(sessionDir, slashName); err != nil {
		return nil, FileMeta{}, fmt.Errorf("scratch: resolve read target %q: %w", slashName, err)
	}

	root, err := s.guard.OpenRoot(sessionDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, FileMeta{}, fmt.Errorf("%w: session %q", ErrNotFound, sessionID)
		}
		return nil, FileMeta{}, fmt.Errorf("scratch: open session %q: %w", sessionID, err)
	}
	defer func() { _ = root.Close() }()

	relPath := filepath.FromSlash(slashName)
	f, err := root.Open(relPath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, FileMeta{}, fmt.Errorf("%w: %s/%s", ErrNotFound, sessionID, slashName)
		}
		return nil, FileMeta{}, fmt.Errorf("scratch: open %q: %w", slashName, err)
	}
	defer func() { _ = f.Close() }()

	info, err := f.Stat()
	if err != nil {
		return nil, FileMeta{}, fmt.Errorf("scratch: stat %q: %w", slashName, err)
	}
	if info.IsDir() {
		return nil, FileMeta{}, fmt.Errorf("scratch: %q is a directory", slashName)
	}

	data, err := io.ReadAll(f)
	if err != nil {
		return nil, FileMeta{}, fmt.Errorf("scratch: read %q: %w", slashName, err)
	}

	uri, err := s.URI(sessionID, slashName)
	if err != nil {
		return nil, FileMeta{}, err
	}

	meta := FileMeta{
		SessionID: sessionID,
		Name:      slashName,
		URI:       uri,
		MIMEType:  s.lookupMIMETypeLocked(sessionID, slashName),
		Size:      info.Size(),
		UpdatedAt: info.ModTime().UTC(),
	}
	return data, meta, nil
}

// ListFiles lists files within sessionID (or across all active sessions when
// sessionID is empty), sorted deterministically by URI.
func (s *Store) ListFiles(sessionID string) ([]FileMeta, error) {
	if s == nil {
		return nil, errors.New("scratch: store is nil")
	}
	if sessionID != "" {
		if err := s.ValidateSessionID(sessionID); err != nil {
			return nil, err
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var sessionIDs []string
	if sessionID != "" {
		if _, _, err := s.resolveExistingSessionLocked(sessionID); err != nil {
			return nil, err
		}
		sessionIDs = []string{sessionID}
	} else {
		entries, err := os.ReadDir(s.baseDir)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil, nil
			}
			return nil, fmt.Errorf("scratch: read base directory: %w", err)
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			if s.ValidateSessionID(entry.Name()) != nil {
				continue
			}
			sessionIDs = append(sessionIDs, entry.Name())
		}
	}

	var files []FileMeta
	for _, sid := range sessionIDs {
		sessionFiles, err := s.listSessionFilesLocked(sid)
		if err != nil {
			return nil, err
		}
		files = append(files, sessionFiles...)
	}

	slices.SortFunc(files, func(a, b FileMeta) int {
		return cmp.Compare(a.URI, b.URI)
	})
	return files, nil
}

// DeleteSession validates sessionID and removes <BaseDir>/<sessionID> safely,
// strictly confined under BaseDir. Deleting a non-existent session succeeds.
func (s *Store) DeleteSession(sessionID string) error {
	if s == nil {
		return errors.New("scratch: store is nil")
	}
	if err := s.ValidateSessionID(sessionID); err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	return s.deleteSessionLocked(sessionID)
}

// Prune removes sessions older than TTL (measured via Clock) and trims the
// oldest remaining sessions when the count exceeds MaxSessions. It returns the
// number of pruned sessions.
func (s *Store) Prune() (int, error) {
	if s == nil {
		return 0, errors.New("scratch: store is nil")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	return s.pruneLocked()
}

type sessionEntry struct {
	id        string
	createdAt time.Time
	seq       uint64
}

func (s *Store) pruneLocked() (int, error) {
	entries, err := os.ReadDir(s.baseDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return 0, nil
		}
		return 0, fmt.Errorf("scratch: read base directory: %w", err)
	}

	now := s.clock().UTC()
	var active []sessionEntry
	pruned := 0

	for _, entry := range entries {
		// DirEntry.IsDir uses Lstat / directory type and does not follow symlinks.
		if !entry.IsDir() {
			continue
		}
		id := entry.Name()
		if s.ValidateSessionID(id) != nil {
			continue
		}

		createdAt, ok := s.created[id]
		if !ok {
			info, infoErr := entry.Info()
			if infoErr != nil {
				if errors.Is(infoErr, fs.ErrNotExist) {
					continue
				}
				return pruned, fmt.Errorf("scratch: stat session %q: %w", id, infoErr)
			}
			createdAt = info.ModTime().UTC()
		}

		if now.Sub(createdAt) > s.ttl {
			if err := s.deleteSessionLocked(id); err != nil {
				return pruned, err
			}
			pruned++
			continue
		}

		active = append(active, sessionEntry{
			id:        id,
			createdAt: createdAt,
			seq:       s.seq[id],
		})
	}

	if len(active) <= s.maxSessions {
		return pruned, nil
	}

	slices.SortFunc(active, func(a, b sessionEntry) int {
		if !a.createdAt.Equal(b.createdAt) {
			if a.createdAt.Before(b.createdAt) {
				return -1
			}
			return 1
		}
		if c := cmp.Compare(a.seq, b.seq); c != 0 {
			return c
		}
		return cmp.Compare(a.id, b.id)
	})

	excess := len(active) - s.maxSessions
	for i := 0; i < excess; i++ {
		if err := s.deleteSessionLocked(active[i].id); err != nil {
			return pruned, err
		}
		pruned++
	}
	return pruned, nil
}

func (s *Store) deleteSessionLocked(sessionID string) error {
	sessionDir := filepath.Join(s.baseDir, sessionID)

	info, err := os.Lstat(sessionDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			s.forgetSessionLocked(sessionID)
			return nil
		}
		return fmt.Errorf("scratch: lstat session %q: %w", sessionID, err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("scratch: session %q must not be a symlink", sessionID)
	}
	if !info.IsDir() {
		return fmt.Errorf("scratch: session %q is not a directory", sessionID)
	}

	if err := pathguard.EnsureConfined([]string{s.baseDir}, sessionDir); err != nil {
		return fmt.Errorf("scratch: confine delete for session %q: %w", sessionID, err)
	}
	if err := s.guard.AssertNotPluginRoot(sessionDir); err != nil {
		return fmt.Errorf("scratch: %w", err)
	}

	if err := os.RemoveAll(sessionDir); err != nil {
		return fmt.Errorf("scratch: remove session %q: %w", sessionID, err)
	}
	s.forgetSessionLocked(sessionID)
	return nil
}

func (s *Store) forgetSessionLocked(sessionID string) {
	delete(s.created, sessionID)
	delete(s.seq, sessionID)
	prefix := sessionID + "/"
	for k := range s.mimeTypes {
		if strings.HasPrefix(k, prefix) {
			delete(s.mimeTypes, k)
		}
	}
}

func (s *Store) resolveExistingSessionLocked(sessionID string) (string, string, error) {
	sessionDir := filepath.Join(s.baseDir, sessionID)
	info, err := os.Lstat(sessionDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return "", "", fmt.Errorf("%w: session %q", ErrNotFound, sessionID)
		}
		return "", "", fmt.Errorf("scratch: stat session %q: %w", sessionID, err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", "", fmt.Errorf("scratch: session %q must not be a symlink", sessionID)
	}
	if !info.IsDir() {
		return "", "", fmt.Errorf("scratch: session %q is not a directory", sessionID)
	}

	resolvedBase, err := s.guard.ResolveRoot(s.baseDir)
	if err != nil {
		return "", "", fmt.Errorf("scratch: resolve base directory: %w", err)
	}
	resolvedSession, err := s.guard.ResolveRoot(sessionDir)
	if err != nil {
		return "", "", fmt.Errorf("scratch: resolve session %q: %w", sessionID, err)
	}
	if err := pathguard.EnsureConfined([]string{resolvedBase}, resolvedSession); err != nil {
		return "", "", fmt.Errorf("scratch: session %q escapes base directory: %w", sessionID, err)
	}
	return sessionDir, resolvedSession, nil
}

func (s *Store) listSessionFilesLocked(sessionID string) ([]FileMeta, error) {
	sessionDir, _, err := s.resolveExistingSessionLocked(sessionID)
	if err != nil {
		return nil, err
	}

	root, err := s.guard.OpenRoot(sessionDir)
	if err != nil {
		return nil, fmt.Errorf("scratch: open session %q: %w", sessionID, err)
	}
	defer func() { _ = root.Close() }()

	var files []FileMeta
	walkErr := fs.WalkDir(root.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if p == "." {
			return nil
		}
		if d.Type()&fs.ModeSymlink != 0 {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if s.guard.ValidateLocal(p) != nil {
			return nil
		}
		info, infoErr := d.Info()
		if infoErr != nil {
			return infoErr
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		uri, uriErr := s.URI(sessionID, p)
		if uriErr != nil {
			return uriErr
		}
		files = append(files, FileMeta{
			SessionID: sessionID,
			Name:      p,
			URI:       uri,
			MIMEType:  s.lookupMIMETypeLocked(sessionID, p),
			Size:      info.Size(),
			UpdatedAt: info.ModTime().UTC(),
		})
		return nil
	})
	if walkErr != nil {
		return nil, fmt.Errorf("scratch: list session %q: %w", sessionID, walkErr)
	}
	return files, nil
}

func (s *Store) validateFileName(name string) (string, error) {
	if err := s.guard.ValidateLocal(name); err != nil {
		return "", fmt.Errorf("scratch: invalid file name %q: %w", name, err)
	}
	slashName := path.Clean(strings.ReplaceAll(name, "\\", "/"))
	if slashName == "" || slashName == "." || slashName == ".." || strings.HasPrefix(slashName, "/") {
		return "", fmt.Errorf("scratch: invalid file name %q", name)
	}
	if err := s.guard.ValidateLocal(slashName); err != nil {
		return "", fmt.Errorf("scratch: invalid file name %q: %w", name, err)
	}
	return slashName, nil
}

func (s *Store) lookupMIMETypeLocked(sessionID, slashName string) string {
	if mt, ok := s.mimeTypes[mimeKey(sessionID, slashName)]; ok && mt != "" {
		return mt
	}
	return inferMIMEType(slashName)
}

func mimeKey(sessionID, slashName string) string {
	return sessionID + "/" + slashName
}

func inferMIMEType(name string) string {
	ext := strings.ToLower(path.Ext(name))
	if ext != "" {
		if mt := mime.TypeByExtension(ext); mt != "" {
			return mt
		}
		switch ext {
		case ".md", ".markdown":
			return "text/markdown; charset=utf-8"
		case ".txt":
			return "text/plain; charset=utf-8"
		case ".yaml", ".yml":
			return "application/yaml"
		case ".csv":
			return "text/csv; charset=utf-8"
		}
	}
	return defaultMIMEType
}

// normalizeScheme validates an RFC 3986 URI scheme ([a-z][a-z0-9+.-]*) and
// returns its lowercase canonical form.
func normalizeScheme(raw string) (string, error) {
	if raw == "" {
		return "", fmt.Errorf("%w: scheme must not be empty", ErrInvalidScheme)
	}
	scheme := strings.ToLower(raw)
	if scheme[0] < 'a' || scheme[0] > 'z' {
		return "", fmt.Errorf("%w: %q must start with an ASCII letter", ErrInvalidScheme, raw)
	}
	for i := 1; i < len(scheme); i++ {
		c := scheme[i]
		valid := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '-' || c == '.'
		if !valid {
			return "", fmt.Errorf("%w: %q contains disallowed character %q", ErrInvalidScheme, raw, c)
		}
	}
	return scheme, nil
}

const maxCanonicalSymlinkHops = 40

func canonicalizePath(p string) (string, bool) {
	if strings.TrimSpace(p) == "" || strings.ContainsRune(p, 0) {
		return "", false
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", false
	}
	cur := filepath.Clean(abs)

	for hops := 0; hops < maxCanonicalSymlinkHops; hops++ {
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			return filepath.Clean(resolved), true
		}

		walk := cur
		var tail []string
		followedSymlink := false

		for {
			info, lerr := os.Lstat(walk)
			if lerr == nil {
				if info.Mode()&os.ModeSymlink != 0 {
					if resolved, err := filepath.EvalSymlinks(walk); err == nil {
						return joinWithTail(resolved, tail), true
					}
					target, rerr := os.Readlink(walk)
					if rerr != nil {
						return joinWithTail(walk, tail), true
					}
					if !filepath.IsAbs(target) {
						target = filepath.Join(filepath.Dir(walk), target)
					}
					cur = joinWithTail(target, tail)
					followedSymlink = true
					break
				}
				if resolved, err := filepath.EvalSymlinks(walk); err == nil {
					return joinWithTail(resolved, tail), true
				}
				return joinWithTail(walk, tail), true
			}

			parent := filepath.Dir(walk)
			if parent == walk {
				return filepath.Clean(cur), true
			}
			tail = append(tail, filepath.Base(walk))
			walk = parent
		}

		if !followedSymlink {
			break
		}
	}

	return filepath.Clean(cur), true
}

func joinWithTail(base string, reversedTail []string) string {
	if len(reversedTail) == 0 {
		return filepath.Clean(base)
	}
	parts := make([]string, 0, 1+len(reversedTail))
	parts = append(parts, base)
	for i := len(reversedTail) - 1; i >= 0; i-- {
		parts = append(parts, reversedTail[i])
	}
	return filepath.Clean(filepath.Join(parts...))
}

func isSameOrDescendant(root, dir string) bool {
	root = filepath.Clean(root)
	dir = filepath.Clean(dir)
	for {
		if pathsEqual(dir, root) {
			return true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return false
		}
		dir = parent
	}
}

func pathsEqual(a, b string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}
