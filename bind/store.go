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

// Package bind implements a bounded, concurrency-safe, single-use rendezvous
// store for Connect Workspace handshakes in MCP Apps side panels.
package bind

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// ErrRejected is wrapped by RejectedError when an agent explicitly rejects a
// pending workspace bind request (for example, when no active workspace is
// attached to the conversation).
var ErrRejected = errors.New("bind rejected")

// ErrScratchWorkspace is returned when a workspace binding attempts to bind an
// ephemeral scratch directory as an active project workspace.
var ErrScratchWorkspace = errors.New("bind: scratch directory cannot be bound as a workspace")

// DefaultRejectReason is used when Fail / FailBind is called with an empty reason.
const DefaultRejectReason = "No active workspace is attached to this conversation. Open a project folder or continue in unbound mode."

// RejectedError is returned by Store.Wait when the pending bind token was
// explicitly rejected via Store.Fail or FailBind.
type RejectedError struct {
	Reason string
}

func (e *RejectedError) Error() string {
	if e == nil || strings.TrimSpace(e.Reason) == "" {
		return DefaultRejectReason
	}
	return e.Reason
}

func (e *RejectedError) Unwrap() error {
	return ErrRejected
}

const (
	// DefaultTTL is the default time-to-live for pending bind slots.
	DefaultTTL = 60 * time.Second

	// DefaultMaxEntries is the default cap on concurrent bind slots.
	DefaultMaxEntries = 64

	// DefaultMaxWait is the default ceiling for a single Wait call.
	DefaultMaxWait = 15 * time.Second

	// MinTokenLen is the minimum allowed length for a bind token.
	MinTokenLen = 24

	// MaxTokenLen is the maximum allowed length for a bind token.
	MaxTokenLen = 64
)

// Options configures a Store. Zero values fall back to package defaults.
type Options struct {
	TTL        time.Duration
	MaxEntries int
	MaxWait    time.Duration
	Clock      func() time.Time
}

type slot[T any] struct {
	value        T
	fulfilled    bool
	rejected     bool
	rejectReason string
	expiresAt    time.Time
	seq          uint64
	waiters      int
	ready        chan struct{}
}

// Store is a bounded, concurrency-safe, single-use rendezvous table keyed by
// opaque bind tokens.
type Store[T any] struct {
	mu         sync.Mutex
	ttl        time.Duration
	maxEntries int
	maxWait    time.Duration
	clock      func() time.Time
	validator  func(T) error
	nextSeq    uint64
	slots      map[string]*slot[T]
}

// NewStore creates a Store using opts, filling default values for any zero
// fields.
func NewStore[T any](opts Options) *Store[T] {
	ttl := opts.TTL
	if ttl <= 0 {
		ttl = DefaultTTL
	}
	maxEntries := opts.MaxEntries
	if maxEntries <= 0 {
		maxEntries = DefaultMaxEntries
	}
	maxWait := opts.MaxWait
	if maxWait <= 0 {
		maxWait = DefaultMaxWait
	}
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}

	return &Store[T]{
		ttl:        ttl,
		maxEntries: maxEntries,
		maxWait:    maxWait,
		clock:      clock,
		slots:      make(map[string]*slot[T]),
	}
}

// NewStoreWithValidator creates a Store using opts and configures validate to
// run inside Fulfill before storing values or waking blocked waiters.
func NewStoreWithValidator[T any](opts Options, validate func(T) error) *Store[T] {
	s := NewStore[T](opts)
	s.validator = validate
	return s
}

// SetValidator installs or replaces the validation function run by Fulfill
// before storing values or waking blocked waiters. Passing nil clears the
// validator.
func (s *Store[T]) SetValidator(fn func(T) error) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.validator = fn
	s.mu.Unlock()
}

// ValidateWorkspacePath verifies that dir is non-empty, contains no null bytes,
// and does not resolve to or inside scratchRoot (canonicalized with symlink
// resolution for existing ancestors). Any path equal to or inside scratchRoot
// returns a plain-English error wrapping ErrScratchWorkspace.
func ValidateWorkspacePath(dir string, scratchRoot string) error {
	if strings.TrimSpace(dir) == "" {
		return errors.New("bind: workspace directory must not be empty")
	}
	if strings.ContainsRune(dir, 0) {
		return errors.New("bind: workspace directory contains null byte")
	}
	if strings.ContainsRune(scratchRoot, 0) {
		return errors.New("bind: scratch root contains null byte")
	}
	if strings.TrimSpace(scratchRoot) == "" {
		return nil
	}

	canonRoot, ok := canonicalizePath(scratchRoot)
	if !ok {
		return fmt.Errorf("bind: invalid scratch root %q", scratchRoot)
	}
	canonDir, ok := canonicalizePath(dir)
	if !ok {
		return fmt.Errorf("bind: invalid workspace directory %q", dir)
	}
	if isSameOrDescendant(canonRoot, canonDir) {
		return fmt.Errorf("%w: %q is an ephemeral scratch directory; pass the active project workspace instead", ErrScratchWorkspace, dir)
	}
	return nil
}

// RejectScratchPath validates that dir is a valid workspace path outside
// <absDataDir>/scratch, returning an error wrapping ErrScratchWorkspace when
// dir resolves to or inside the scratch directory.
func RejectScratchPath(dataDir, dir string) error {
	if strings.TrimSpace(dataDir) == "" {
		return errors.New("bind: data directory must not be empty")
	}
	if strings.ContainsRune(dataDir, 0) {
		return errors.New("bind: data directory contains null byte")
	}
	absDataDir, err := filepath.Abs(dataDir)
	if err != nil {
		return fmt.Errorf("bind: resolve data directory %q: %w", dataDir, err)
	}
	return ValidateWorkspacePath(dir, filepath.Join(absDataDir, "scratch"))
}

// RejectScratchWorkspace builds a Store validator that extracts the workspace
// directory from each fulfilled value and rejects any path resolving to or
// inside scratchRoot with an error wrapping ErrScratchWorkspace.
func RejectScratchWorkspace[T any](scratchRoot string, extractDir func(T) string) func(T) error {
	return func(value T) error {
		if extractDir == nil {
			return errors.New("bind: workspace directory extractor must not be nil")
		}
		return ValidateWorkspacePath(extractDir(value), scratchRoot)
	}
}

// ValidateToken validates that token has length within [MinTokenLen, MaxTokenLen]
// and contains only URL-safe ASCII characters ([A-Za-z0-9_-]).
func ValidateToken(token string) error {
	if len(token) < MinTokenLen {
		return fmt.Errorf("bind token too short: got %d characters, minimum is %d", len(token), MinTokenLen)
	}
	if len(token) > MaxTokenLen {
		return fmt.Errorf("bind token too long: got %d characters, maximum is %d", len(token), MaxTokenLen)
	}
	for i := range len(token) {
		c := token[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '_' && c != '-' {
			return fmt.Errorf("bind token contains invalid character %q at index %d (allowed: [A-Za-z0-9_-])", c, i)
		}
	}
	return nil
}

// Fulfill stores value for token. If a validator is configured on s, it runs
// before mutating state or waking waiters and refuses invalid values. If a Wait
// call is already blocked on token, it wakes up immediately with value.
// Otherwise value is retained until either a single Wait consumes it, TTL
// expires, or earliest-expiring eviction frees space at MaxEntries capacity.
func (s *Store[T]) Fulfill(token string, value T) error {
	if s == nil {
		return errors.New("bind: store must not be nil")
	}
	if err := ValidateToken(token); err != nil {
		return err
	}

	s.mu.Lock()
	validate := s.validator
	s.mu.Unlock()
	if validate != nil {
		if err := validate(value); err != nil {
			return err
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.clock()
	s.pruneLocked(now)

	if existing, ok := s.slots[token]; ok {
		existing.value = value
		existing.fulfilled = true
		existing.rejected = false
		existing.rejectReason = ""
		existing.expiresAt = now.Add(s.ttl)
		s.nextSeq++
		existing.seq = s.nextSeq
		existing.signalLocked()
		return nil
	}

	if len(s.slots) >= s.maxEntries {
		s.evictEarliestLocked()
	}

	s.nextSeq++
	s.slots[token] = &slot[T]{
		value:     value,
		fulfilled: true,
		expiresAt: now.Add(s.ttl),
		seq:       s.nextSeq,
	}
	return nil
}

// Fail marks token as explicitly rejected with a plain-English reason so any
// blocked Wait call wakes up immediately with *RejectedError (wrapping
// ErrRejected) instead of spinning until timeout or manual Cancel. If reason
// is blank, DefaultRejectReason is used.
func (s *Store[T]) Fail(token string, reason string) error {
	if err := ValidateToken(token); err != nil {
		return err
	}
	cleanReason := strings.TrimSpace(reason)
	if cleanReason == "" {
		cleanReason = DefaultRejectReason
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.clock()
	s.pruneLocked(now)

	var zero T
	if existing, ok := s.slots[token]; ok {
		existing.value = zero
		existing.fulfilled = false
		existing.rejected = true
		existing.rejectReason = cleanReason
		existing.expiresAt = now.Add(s.ttl)
		s.nextSeq++
		existing.seq = s.nextSeq
		existing.signalLocked()
		return nil
	}

	if len(s.slots) >= s.maxEntries {
		s.evictEarliestLocked()
	}

	s.nextSeq++
	s.slots[token] = &slot[T]{
		rejected:     true,
		rejectReason: cleanReason,
		expiresAt:    now.Add(s.ttl),
		seq:          s.nextSeq,
	}
	return nil
}

// FailBind is a package-level helper equivalent to store.Fail(token, reason).
func FailBind[T any](store *Store[T], token string, reason string) error {
	if store == nil {
		return errors.New("bind: store must not be nil")
	}
	return store.Fail(token, reason)
}

// Wait blocks until token is fulfilled, timeout elapses, or ctx is cancelled.
// It clamps timeout to (0, MaxWait], consumes a fulfilled slot strictly once,
// and returns (value, true, nil) on delivery, (zero, false, nil) on timeout or
// eviction, and (zero, false, ctx.Err()) on context cancellation.
func (s *Store[T]) Wait(ctx context.Context, token string, timeout time.Duration) (T, bool, error) {
	var zero T
	if err := ValidateToken(token); err != nil {
		return zero, false, err
	}
	if err := ctx.Err(); err != nil {
		return zero, false, err
	}
	if timeout <= 0 || timeout > s.maxWait {
		timeout = s.maxWait
	}

	s.mu.Lock()
	now := s.clock()
	s.pruneLocked(now)

	sl, ok := s.slots[token]
	if ok {
		if val, taken, rejErr := s.takeLocked(token, sl); taken || rejErr != nil {
			s.mu.Unlock()
			return val, taken, rejErr
		}
		if sl.ready == nil {
			sl.ready = make(chan struct{})
		}
	} else {
		if len(s.slots) >= s.maxEntries {
			s.evictEarliestLocked()
		}
		s.nextSeq++
		sl = &slot[T]{
			expiresAt: now.Add(s.ttl),
			seq:       s.nextSeq,
			ready:     make(chan struct{}),
		}
		s.slots[token] = sl
	}

	sl.waiters++
	ready := sl.ready
	s.mu.Unlock()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	var ctxErr error
	select {
	case <-ready:
	case <-timer.C:
	case <-ctx.Done():
		ctxErr = ctx.Err()
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	sl.waiters--
	if ctxErr == nil {
		if val, taken, rejErr := s.takeLocked(token, sl); taken || rejErr != nil {
			return val, taken, rejErr
		}
	}
	if !sl.fulfilled && !sl.rejected && sl.waiters == 0 && s.slots[token] == sl {
		delete(s.slots, token)
	}
	return zero, false, ctxErr
}

func (s *Store[T]) takeLocked(token string, sl *slot[T]) (T, bool, error) {
	var zero T
	if sl.rejected {
		reason := sl.rejectReason
		sl.rejected = false
		sl.rejectReason = ""
		if s.slots[token] == sl {
			delete(s.slots, token)
		}
		return zero, false, &RejectedError{Reason: reason}
	}
	if !sl.fulfilled {
		return zero, false, nil
	}
	val := sl.value
	sl.value = zero
	sl.fulfilled = false
	if s.slots[token] == sl {
		delete(s.slots, token)
	}
	return val, true, nil
}

func (s *Store[T]) pruneLocked(now time.Time) {
	for k, sl := range s.slots {
		if !now.Before(sl.expiresAt) {
			delete(s.slots, k)
			sl.signalLocked()
		}
	}
}

func (s *Store[T]) evictEarliestLocked() {
	var (
		bestKey  string
		bestSlot *slot[T]
	)
	for k, sl := range s.slots {
		if bestSlot == nil ||
			sl.expiresAt.Before(bestSlot.expiresAt) ||
			(sl.expiresAt.Equal(bestSlot.expiresAt) && sl.seq < bestSlot.seq) {
			bestKey = k
			bestSlot = sl
		}
	}
	if bestSlot != nil {
		delete(s.slots, bestKey)
		bestSlot.signalLocked()
	}
}

func (sl *slot[T]) signalLocked() {
	if sl.ready != nil {
		close(sl.ready)
		sl.ready = nil
	}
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
