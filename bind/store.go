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
	"fmt"
	"sync"
	"time"
)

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
	value     T
	fulfilled bool
	expiresAt time.Time
	seq       uint64
	waiters   int
	ready     chan struct{}
}

// Store is a bounded, concurrency-safe, single-use rendezvous table keyed by
// opaque bind tokens.
type Store[T any] struct {
	mu         sync.Mutex
	ttl        time.Duration
	maxEntries int
	maxWait    time.Duration
	clock      func() time.Time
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

// Fulfill stores value for token. If a Wait call is already blocked on token,
// it wakes up immediately with value. Otherwise value is retained until either
// a single Wait consumes it, TTL expires, or earliest-expiring eviction frees
// space at MaxEntries capacity.
func (s *Store[T]) Fulfill(token string, value T) error {
	if err := ValidateToken(token); err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.clock()
	s.pruneLocked(now)

	if existing, ok := s.slots[token]; ok {
		existing.value = value
		existing.fulfilled = true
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
		if val, taken := s.takeLocked(token, sl); taken {
			s.mu.Unlock()
			return val, true, nil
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
		if val, taken := s.takeLocked(token, sl); taken {
			return val, true, nil
		}
	}
	if !sl.fulfilled && sl.waiters == 0 && s.slots[token] == sl {
		delete(s.slots, token)
	}
	return zero, false, ctxErr
}

func (s *Store[T]) takeLocked(token string, sl *slot[T]) (T, bool) {
	var zero T
	if !sl.fulfilled {
		return zero, false
	}
	val := sl.value
	sl.value = zero
	sl.fulfilled = false
	if s.slots[token] == sl {
		delete(s.slots, token)
	}
	return val, true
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
