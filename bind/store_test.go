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
	"sync/atomic"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	base, err := os.MkdirTemp("", "mcp-app-kit-bind-env-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "create isolated test env dir: %v\n", err)
		os.Exit(1)
	}
	home := filepath.Join(base, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		_ = os.RemoveAll(base)
		fmt.Fprintf(os.Stderr, "create isolated test home: %v\n", err)
		os.Exit(1)
	}
	for k, v := range map[string]string{
		"HOME":            home,
		"USERPROFILE":     home,
		"XDG_CONFIG_HOME": filepath.Join(base, "xdg-config"),
		"XDG_CACHE_HOME":  filepath.Join(base, "xdg-cache"),
		"LOCALAPPDATA":    filepath.Join(base, "localappdata"),
		"APPDATA":         filepath.Join(base, "appdata"),
	} {
		if err := os.Setenv(k, v); err != nil {
			_ = os.RemoveAll(base)
			fmt.Fprintf(os.Stderr, "setenv %s: %v\n", k, err)
			os.Exit(1)
		}
	}
	for _, k := range []string{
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
		_ = os.Unsetenv(k)
	}
	code := m.Run()
	_ = os.RemoveAll(base)
	os.Exit(code)
}

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(start time.Time) *fakeClock {
	return &fakeClock{now: start}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func activeSlots[T any](s *Store[T]) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(s.clock())
	return len(s.slots)
}

func TestValidateToken(t *testing.T) {
	t.Parallel()

	if MinTokenLen != 24 || MaxTokenLen != 64 {
		t.Fatalf("token bounds = [%d, %d], want [24, 64]", MinTokenLen, MaxTokenLen)
	}

	cases := []struct {
		name    string
		token   string
		wantErr bool
	}{
		{name: "min_length", token: strings.Repeat("a", MinTokenLen), wantErr: false},
		{name: "max_length", token: strings.Repeat("Z", MaxTokenLen), wantErr: false},
		{name: "allowed_charset", token: "AbcDef0123456789_-abcdef", wantErr: false},
		{name: "too_short", token: strings.Repeat("a", MinTokenLen-1), wantErr: true},
		{name: "too_long", token: strings.Repeat("a", MaxTokenLen+1), wantErr: true},
		{name: "space_rejected", token: "valid_prefix_1234567 890", wantErr: true},
		{name: "slash_rejected", token: "valid_prefix_1234567/890", wantErr: true},
		{name: "dot_rejected", token: "valid_prefix_1234567.890", wantErr: true},
		{name: "non_ascii_rejected", token: "valid_prefix_1234567é890", wantErr: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			err := ValidateToken(tc.token)
			if tc.wantErr && err == nil {
				t.Fatalf("ValidateToken(%q) = nil, want error", tc.token)
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("ValidateToken(%q) = %v, want nil", tc.token, err)
			}
		})
	}
}

func TestStoreFulfillBeforeWaitAndSingleUse(t *testing.T) {
	t.Parallel()

	type binding struct {
		Workspace string
		Target    string
	}

	s := NewStore[binding](Options{})
	token := "token_fulfill_before_wait_01"
	want := binding{
		Workspace: "/repo/main",
		Target:    "README.md",
	}

	if err := s.Fulfill(token, want); err != nil {
		t.Fatalf("Fulfill() error = %v", err)
	}
	if got := activeSlots(s); got != 1 {
		t.Fatalf("activeSlots() = %d, want 1", got)
	}

	got, ok, err := s.Wait(context.Background(), token, time.Second)
	if err != nil {
		t.Fatalf("first Wait() error = %v", err)
	}
	if !ok {
		t.Fatalf("first Wait() ok = false, want true")
	}
	if got != want {
		t.Fatalf("first Wait() = %+v, want %+v", got, want)
	}
	if n := activeSlots(s); n != 0 {
		t.Fatalf("activeSlots() after single-use consume = %d, want 0", n)
	}

	// Second Wait must not see the already-consumed binding.
	got2, ok2, err := s.Wait(context.Background(), token, 25*time.Millisecond)
	if err != nil {
		t.Fatalf("second Wait() error = %v", err)
	}
	if ok2 {
		t.Fatalf("second Wait() ok = true (got %+v), want false", got2)
	}
	if n := activeSlots(s); n != 0 {
		t.Fatalf("activeSlots() after timeout cleanup = %d, want 0", n)
	}
}

func TestStoreWaitBeforeFulfillInstantWakeup(t *testing.T) {
	t.Parallel()

	s := NewStore[string](Options{MaxWait: 5 * time.Second})
	token := "token_wait_before_fulfill_01"

	type waitRes struct {
		val string
		ok  bool
		err error
		dur time.Duration
	}
	ch := make(chan waitRes, 1)

	go func() {
		start := time.Now()
		val, ok, err := s.Wait(context.Background(), token, 5*time.Second)
		ch <- waitRes{val: val, ok: ok, err: err, dur: time.Since(start)}
	}()

	// Wait until the waiter slot is registered.
	deadline := time.Now().Add(time.Second)
	for activeSlots(s) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for waiter slot registration")
		}
		time.Sleep(time.Millisecond)
	}

	if err := s.Fulfill(token, "bound-workspace"); err != nil {
		t.Fatalf("Fulfill() error = %v", err)
	}

	res := <-ch
	if res.err != nil {
		t.Fatalf("Wait() error = %v", res.err)
	}
	if !res.ok || res.val != "bound-workspace" {
		t.Fatalf("Wait() = (%q, %v), want (%q, true)", res.val, res.ok, "bound-workspace")
	}
	if res.dur > time.Second {
		t.Fatalf("Wait() wakeup took %v, expected instant wakeup", res.dur)
	}
	if n := activeSlots(s); n != 0 {
		t.Fatalf("activeSlots() after wakeup consume = %d, want 0", n)
	}
}

func TestStoreSequentialWaitBurstsCatchLateFulfill(t *testing.T) {
	t.Parallel()

	s := NewStore[string](Options{})
	token := "token_sequential_bursts_01"

	// First short wait times out without fulfillment.
	_, ok, err := s.Wait(context.Background(), token, 15*time.Millisecond)
	if err != nil || ok {
		t.Fatalf("first Wait() = (_, %v, %v), want (_, false, nil)", ok, err)
	}

	// Fulfillment arrives between bursts.
	if err := s.Fulfill(token, "late-value"); err != nil {
		t.Fatalf("Fulfill() error = %v", err)
	}

	// Second wait catches it immediately.
	val, ok, err := s.Wait(context.Background(), token, time.Second)
	if err != nil || !ok || val != "late-value" {
		t.Fatalf("second Wait() = (%q, %v, %v), want (%q, true, nil)", val, ok, err, "late-value")
	}
}

func TestStoreTTLExpiration(t *testing.T) {
	t.Parallel()

	clk := newFakeClock(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	s := NewStore[string](Options{
		TTL:   30 * time.Second,
		Clock: clk.Now,
	})
	token := "token_ttl_expiration_001"

	if err := s.Fulfill(token, "ephemeral"); err != nil {
		t.Fatalf("Fulfill() error = %v", err)
	}
	if got := activeSlots(s); got != 1 {
		t.Fatalf("activeSlots() before expiry = %d, want 1", got)
	}

	clk.Advance(29 * time.Second)
	if got := activeSlots(s); got != 1 {
		t.Fatalf("activeSlots() at 29s = %d, want 1", got)
	}

	clk.Advance(1 * time.Second)
	if got := activeSlots(s); got != 0 {
		t.Fatalf("activeSlots() at 30s = %d, want 0", got)
	}

	_, ok, err := s.Wait(context.Background(), token, 15*time.Millisecond)
	if err != nil {
		t.Fatalf("Wait() after expiry error = %v", err)
	}
	if ok {
		t.Fatal("Wait() after expiry returned ok = true, want false")
	}
}

func TestStoreEarliestExpiringEviction(t *testing.T) {
	t.Parallel()

	clk := newFakeClock(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	s := NewStore[string](Options{
		TTL:        60 * time.Second,
		MaxEntries: 3,
		Clock:      clk.Now,
	})

	tok1 := "token_evict_earliest_001"
	tok2 := "token_evict_earliest_002"
	tok3 := "token_evict_earliest_003"
	tok4 := "token_evict_earliest_004"

	// Insert tok1 at t=0 (expires t=60), tok2 at t=10 (expires t=70), tok3 at t=20 (expires t=80).
	if err := s.Fulfill(tok1, "v1"); err != nil {
		t.Fatalf("Fulfill(tok1) error = %v", err)
	}
	clk.Advance(10 * time.Second)
	if err := s.Fulfill(tok2, "v2"); err != nil {
		t.Fatalf("Fulfill(tok2) error = %v", err)
	}
	clk.Advance(10 * time.Second)
	if err := s.Fulfill(tok3, "v3"); err != nil {
		t.Fatalf("Fulfill(tok3) error = %v", err)
	}

	// Refresh tok1 at t=30 so its expiresAt becomes t=90; now tok2 (t=70) is earliest-expiring!
	clk.Advance(10 * time.Second)
	if err := s.Fulfill(tok1, "v1-refreshed"); err != nil {
		t.Fatalf("Fulfill(tok1 refresh) error = %v", err)
	}

	// Inserting tok4 at capacity=3 must evict tok2 (earliest expiresAt=t=70).
	clk.Advance(5 * time.Second)
	if err := s.Fulfill(tok4, "v4"); err != nil {
		t.Fatalf("Fulfill(tok4) error = %v", err)
	}
	if got := activeSlots(s); got != 3 {
		t.Fatalf("activeSlots() = %d, want 3", got)
	}

	// tok1, tok3, tok4 must all still be present with expected values (proving
	// tok2 was the slot evicted at capacity=3).
	for _, want := range []struct {
		tok string
		val string
	}{
		{tok1, "v1-refreshed"},
		{tok3, "v3"},
		{tok4, "v4"},
	} {
		got, ok, err := s.Wait(context.Background(), want.tok, time.Second)
		if err != nil || !ok || got != want.val {
			t.Fatalf("Wait(%s) = (%q, %v, %v), want (%q, true, nil)", want.tok, got, ok, err, want.val)
		}
	}

	// tok2 was evicted and must not be present.
	if _, ok, err := s.Wait(context.Background(), tok2, 10*time.Millisecond); err != nil || ok {
		t.Fatalf("Wait(tok2) = (_, %v, %v), want (_, false, nil)", ok, err)
	}
	if got := activeSlots(s); got != 0 {
		t.Fatalf("activeSlots() = %d, want 0", got)
	}
}

func TestStoreContextCancellation(t *testing.T) {
	t.Parallel()

	s := NewStore[string](Options{})
	token := "token_context_cancel_001"

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(20 * time.Millisecond)
		cancel()
	}()

	_, ok, err := s.Wait(ctx, token, 5*time.Second)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Wait() error = %v, want context.Canceled", err)
	}
	if ok {
		t.Fatal("Wait() ok = true, want false")
	}
	if n := activeSlots(s); n != 0 {
		t.Fatalf("activeSlots() after cancel = %d, want 0", n)
	}
}

func TestStoreTimeoutClampedToMaxWait(t *testing.T) {
	t.Parallel()

	s := NewStore[string](Options{MaxWait: 30 * time.Millisecond})
	token := "token_timeout_clamp_0001"

	start := time.Now()
	_, ok, err := s.Wait(context.Background(), token, 10*time.Second)
	elapsed := time.Since(start)
	if err != nil || ok {
		t.Fatalf("Wait() = (_, %v, %v), want (_, false, nil)", ok, err)
	}
	if elapsed > 500*time.Millisecond {
		t.Fatalf("Wait() took %v, expected clamping to MaxWait (30ms)", elapsed)
	}
}

func TestStoreInvalidTokensRejected(t *testing.T) {
	t.Parallel()

	s := NewStore[string](Options{})
	if err := s.Fulfill("short", "v"); err == nil {
		t.Fatal("Fulfill(short) = nil, want error")
	}
	if _, _, err := s.Wait(context.Background(), "short", time.Second); err == nil {
		t.Fatal("Wait(short) = nil, want error")
	}
}

func TestStoreConcurrentStress(t *testing.T) {
	t.Parallel()

	s := NewStore[int](Options{
		MaxEntries: 128,
		MaxWait:    time.Second,
	})

	const pairs = 64
	var delivered atomic.Int64
	var wg sync.WaitGroup

	for i := range pairs {
		tok := fmt.Sprintf("stress_token_0000_%08d", i)
		// Spawn two competing waiters and one fulfiller per token to verify
		// strictly single-use delivery under concurrent contention.
		for range 2 {
			wg.Add(1)
			go func(token string, want int) {
				defer wg.Done()
				val, ok, err := s.Wait(context.Background(), token, 500*time.Millisecond)
				if err != nil {
					t.Errorf("Wait(%s) unexpected error: %v", token, err)
					return
				}
				if ok {
					if val != want {
						t.Errorf("Wait(%s) = %d, want %d", token, val, want)
					}
					delivered.Add(1)
				}
			}(tok, i)
		}

		wg.Add(1)
		go func(token string, val int) {
			defer wg.Done()
			if val%2 == 0 {
				time.Sleep(time.Duration(val%5) * time.Millisecond)
			}
			if err := s.Fulfill(token, val); err != nil {
				t.Errorf("Fulfill(%s) error: %v", token, err)
			}
		}(tok, i)
	}

	wg.Wait()

	if got := delivered.Load(); got != pairs {
		t.Fatalf("total single-use deliveries = %d, want exactly %d", got, pairs)
	}
	if n := activeSlots(s); n != 0 {
		t.Fatalf("activeSlots() after stress = %d, want 0", n)
	}
}

func TestStoreFailBeforeWaitAndSingleUse(t *testing.T) {
	t.Parallel()

	s := NewStore[string](Options{})
	token := "token_fail_before_wait_0001"
	reason := "No active workspace is open in this chat."

	if err := FailBind(s, token, reason); err != nil {
		t.Fatalf("FailBind() error = %v", err)
	}
	if got := activeSlots(s); got != 1 {
		t.Fatalf("activeSlots() = %d, want 1", got)
	}

	got, ok, err := s.Wait(context.Background(), token, time.Second)
	if ok {
		t.Fatalf("Wait() ok = true, want false on rejected token")
	}
	if got != "" {
		t.Fatalf("Wait() value = %q, want zero value", got)
	}
	if !errors.Is(err, ErrRejected) {
		t.Fatalf("Wait() error = %v, want errors.Is(ErrRejected)", err)
	}
	var rejErr *RejectedError
	if !errors.As(err, &rejErr) || rejErr.Reason != reason {
		t.Fatalf("RejectedError = %+v, want Reason %q", rejErr, reason)
	}
	if n := activeSlots(s); n != 0 {
		t.Fatalf("activeSlots() after rejection consumed = %d, want 0", n)
	}

	// Single-use: a second Wait must NOT replay the rejection.
	_, ok, err = s.Wait(context.Background(), token, 20*time.Millisecond)
	if err != nil || ok {
		t.Fatalf("second Wait() = (_, %v, %v), want (false, nil)", ok, err)
	}
}

func TestStoreFailWakesBlockedWaitImmediately(t *testing.T) {
	t.Parallel()

	s := NewStore[string](Options{MaxWait: 5 * time.Second})
	token := "token_fail_wakes_waiter_001"

	errCh := make(chan error, 1)
	start := time.Now()
	go func() {
		_, _, err := s.Wait(context.Background(), token, 5*time.Second)
		errCh <- err
	}()

	// Wait until the waiter registers its slot.
	deadline := time.Now().Add(time.Second)
	for activeSlots(s) == 0 && time.Now().Before(deadline) {
		time.Sleep(2 * time.Millisecond)
	}

	// Blank reason must fall back cleanly to DefaultRejectReason.
	if err := s.Fail(token, "   "); err != nil {
		t.Fatalf("Fail() error = %v", err)
	}

	err := <-errCh
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("Wait took %v after Fail(), want immediate wakeup", elapsed)
	}
	if !errors.Is(err, ErrRejected) {
		t.Fatalf("Wait() error = %v, want ErrRejected", err)
	}
	if err.Error() != DefaultRejectReason {
		t.Fatalf("Wait() error text = %q, want %q", err.Error(), DefaultRejectReason)
	}
}

func TestStoreFailValidationAndNilGuard(t *testing.T) {
	t.Parallel()

	if err := FailBind[string](nil, "valid_token_0123456789abcdef", "no workspace"); err == nil {
		t.Fatal("FailBind(nil) = nil, want error")
	}
	s := NewStore[string](Options{})
	if err := s.Fail("short", "no workspace"); err == nil {
		t.Fatal("Fail(short) = nil, want error")
	}
}

func TestValidateWorkspacePathAndRejectScratchPath(t *testing.T) {
	t.Parallel()

	dataDir := t.TempDir()
	workspaceDir := t.TempDir()
	scratchRoot := filepath.Join(dataDir, "scratch")
	namedSession := filepath.Join(scratchRoot, "fkIGqt_abc123")
	deepNested := filepath.Join(namedSession, "sub", "dir")
	siblingDir := filepath.Join(dataDir, "scratch-other")

	if err := os.MkdirAll(deepNested, 0o700); err != nil {
		t.Fatalf("mkdir deepNested: %v", err)
	}
	if err := os.MkdirAll(siblingDir, 0o700); err != nil {
		t.Fatalf("mkdir siblingDir: %v", err)
	}

	rejected := []struct {
		name string
		dir  string
	}{
		{name: "exact_scratch_root", dir: scratchRoot},
		{name: "session_subdir", dir: namedSession},
		{name: "deep_nested", dir: deepNested},
		{name: "nonexistent_child", dir: filepath.Join(scratchRoot, "future-sess", "leaf")},
	}
	if resolvedRoot, err := filepath.EvalSymlinks(scratchRoot); err == nil && resolvedRoot != scratchRoot {
		rejected = append(rejected, struct {
			name string
			dir  string
		}{name: "resolved_symlink_ancestor", dir: filepath.Join(resolvedRoot, "fkIGqt_abc123")})
	}

	for _, tc := range rejected {
		t.Run("reject_"+tc.name, func(t *testing.T) {
			err := ValidateWorkspacePath(tc.dir, scratchRoot)
			if !errors.Is(err, ErrScratchWorkspace) {
				t.Errorf("ValidateWorkspacePath(%q, %q) = %v, want ErrScratchWorkspace", tc.dir, scratchRoot, err)
			}
			err = RejectScratchPath(dataDir, tc.dir)
			if !errors.Is(err, ErrScratchWorkspace) {
				t.Errorf("RejectScratchPath(%q, %q) = %v, want ErrScratchWorkspace", dataDir, tc.dir, err)
			}
		})
	}

	for _, allowed := range []string{siblingDir, workspaceDir, dataDir} {
		if err := ValidateWorkspacePath(allowed, scratchRoot); err != nil {
			t.Errorf("ValidateWorkspacePath(%q, %q) = %v, want nil", allowed, scratchRoot, err)
		}
		if err := RejectScratchPath(dataDir, allowed); err != nil {
			t.Errorf("RejectScratchPath(%q, %q) = %v, want nil", dataDir, allowed, err)
		}
	}

	// Blank or null inputs fail fast.
	for _, bad := range []string{"", "   ", "bad\x00workspace"} {
		if err := ValidateWorkspacePath(bad, scratchRoot); err == nil {
			t.Errorf("ValidateWorkspacePath(%q) = nil, want error", bad)
		}
	}
	if err := ValidateWorkspacePath(workspaceDir, "bad\x00root"); err == nil {
		t.Error("ValidateWorkspacePath(null scratchRoot) = nil, want error")
	}
	if err := RejectScratchPath("", workspaceDir); err == nil {
		t.Error("RejectScratchPath(empty dataDir) = nil, want error")
	}

	if runtime.GOOS != "windows" {
		linkDir := filepath.Join(workspaceDir, "symlink-to-scratch")
		if err := os.Symlink(namedSession, linkDir); err != nil {
			t.Fatalf("symlink: %v", err)
		}
		if err := ValidateWorkspacePath(linkDir, scratchRoot); !errors.Is(err, ErrScratchWorkspace) {
			t.Errorf("ValidateWorkspacePath(symlink) = %v, want ErrScratchWorkspace", err)
		}
		if err := ValidateWorkspacePath(filepath.Join(linkDir, "nonexistent"), scratchRoot); !errors.Is(err, ErrScratchWorkspace) {
			t.Errorf("ValidateWorkspacePath(symlink child) = %v, want ErrScratchWorkspace", err)
		}
	}
}

func TestStoreValidatorRejectsScratchWorkspaceOnFulfill(t *testing.T) {
	t.Parallel()

	type binding struct {
		Workspace string
		Target    string
	}

	dataDir := t.TempDir()
	workspaceDir := t.TempDir()
	scratchRoot := filepath.Join(dataDir, "scratch")
	sessionDir := filepath.Join(scratchRoot, "fkIGqt_abc123")
	if err := os.MkdirAll(sessionDir, 0o700); err != nil {
		t.Fatalf("mkdir sessionDir: %v", err)
	}

	s := NewStoreWithValidator[binding](
		Options{MaxWait: 5 * time.Second},
		RejectScratchWorkspace(scratchRoot, func(b binding) string { return b.Workspace }),
	)

	token := "token_guard_scratch_000001"
	err := s.Fulfill(token, binding{Workspace: sessionDir, Target: "draft.md"})
	if !errors.Is(err, ErrScratchWorkspace) {
		t.Fatalf("Fulfill(scratch session) = %v, want ErrScratchWorkspace", err)
	}
	if got := activeSlots(s); got != 0 {
		t.Fatalf("activeSlots() after rejected Fulfill = %d, want 0", got)
	}

	// Blocked Wait must NOT be woken by a rejected scratch Fulfill, and must still
	// receive a subsequent valid workspace Fulfill.
	type waitOut struct {
		val binding
		ok  bool
		err error
	}
	ch := make(chan waitOut, 1)
	go func() {
		v, ok, werr := s.Wait(context.Background(), token, 5*time.Second)
		ch <- waitOut{val: v, ok: ok, err: werr}
	}()

	deadline := time.Now().Add(time.Second)
	for activeSlots(s) == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}

	if err := s.Fulfill(token, binding{Workspace: scratchRoot}); !errors.Is(err, ErrScratchWorkspace) {
		t.Fatalf("Fulfill(scratch root while waiter blocked) = %v, want ErrScratchWorkspace", err)
	}

	select {
	case out := <-ch:
		t.Fatalf("waiter unexpectedly woke up after rejected Fulfill: %+v", out)
	case <-time.After(25 * time.Millisecond):
	}

	want := binding{Workspace: workspaceDir, Target: "README.md"}
	if err := s.Fulfill(token, want); err != nil {
		t.Fatalf("Fulfill(valid workspace) = %v, want nil", err)
	}

	out := <-ch
	if out.err != nil || !out.ok || out.val != want {
		t.Fatalf("Wait() = (%+v, %v, %v), want (%+v, true, nil)", out.val, out.ok, out.err, want)
	}

	// SetValidator can also be attached dynamically to a Store created via NewStore.
	s2 := NewStore[string](Options{})
	s2.SetValidator(RejectScratchWorkspace(scratchRoot, func(dir string) string { return dir }))
	if err := s2.Fulfill("token_set_validator_000001", sessionDir); !errors.Is(err, ErrScratchWorkspace) {
		t.Fatalf("SetValidator Fulfill(scratch) = %v, want ErrScratchWorkspace", err)
	}
	if err := s2.Fulfill("token_set_validator_000001", filepath.Join(dataDir, "scratch-other")); err != nil {
		t.Fatalf("SetValidator Fulfill(sibling) = %v, want nil", err)
	}
}

func TestStoreHardeningAndDanglingSymlinkGuard(t *testing.T) {
	t.Parallel()

	// RejectedError nil and blank-reason fallback to DefaultRejectReason.
	var nilRej *RejectedError
	if got := nilRej.Error(); got != DefaultRejectReason {
		t.Fatalf("(*RejectedError)(nil).Error() = %q, want DefaultRejectReason", got)
	}
	if got := (&RejectedError{Reason: "   "}).Error(); got != DefaultRejectReason {
		t.Fatalf("blank RejectedError.Error() = %q, want DefaultRejectReason", got)
	}

	// Token ASCII boundary characters.
	if err := ValidateToken("azAZ09_-azAZ09_-azAZ09_-"); err != nil {
		t.Fatalf("ValidateToken(boundary allowed) = %v, want nil", err)
	}
	for _, badChar := range []byte{'/', ':', '@', '[', '`', '{'} {
		tok := "azAZ09_-azAZ09_-azAZ09_" + string(badChar)
		if err := ValidateToken(tok); err == nil {
			t.Errorf("ValidateToken(%q) = nil, want error for %q", tok, badChar)
		}
	}

	// Equal-expiresAt eviction tie-break by seq + Fail eviction at capacity + Fail overwriting fulfilled slot.
	fixedNow := time.Date(2026, 4, 1, 12, 0, 0, 0, time.UTC)
	s := NewStore[string](Options{
		TTL:        time.Minute,
		MaxEntries: 2,
		MaxWait:    25 * time.Millisecond,
		Clock:      func() time.Time { return fixedNow },
	})
	tok1 := "token_tie_evict_00000001"
	tok2 := "token_tie_evict_00000002"
	tok3 := "token_tie_evict_00000003"
	if err := s.Fulfill(tok1, "v1"); err != nil {
		t.Fatal(err)
	}
	if err := s.Fulfill(tok2, "v2"); err != nil {
		t.Fatal(err)
	}
	// Fail on a 3rd token at MaxEntries=2 with identical expiresAt must evict tok1 (lowest seq).
	if err := s.Fail(tok3, "no workspace"); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.Wait(context.Background(), tok1, 5*time.Millisecond); err != nil || ok {
		t.Fatalf("expected tok1 evicted by seq tie-break, got ok=%v err=%v", ok, err)
	}
	// Fail overwriting an already-fulfilled tok2 must convert it to rejected (clearing fulfilled).
	if err := s.Fail(tok2, "overwritten rejection"); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.Wait(context.Background(), tok2, time.Second); ok || !errors.Is(err, ErrRejected) {
		t.Fatalf("Wait(overwritten tok2) = (ok=%v, err=%v), want ErrRejected", ok, err)
	}
	if _, ok, err := s.Wait(context.Background(), tok3, time.Second); ok || !errors.Is(err, ErrRejected) {
		t.Fatalf("Wait(tok3) = (ok=%v, err=%v), want ErrRejected", ok, err)
	}

	// Wait with timeout <= 0 clamps to MaxWait (25ms), and pre-cancelled ctx fails immediately without leaking a slot.
	start := time.Now()
	if _, ok, err := s.Wait(context.Background(), "token_nonpos_timeout_001", 0); err != nil || ok {
		t.Fatalf("Wait(timeout=0) = (ok=%v, err=%v), want timeout", ok, err)
	}
	if elapsed := time.Since(start); elapsed < 15*time.Millisecond || elapsed > 500*time.Millisecond {
		t.Fatalf("Wait(timeout=0) elapsed %v, expected ~MaxWait (25ms)", elapsed)
	}
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, ok, err := s.Wait(canceledCtx, "token_precanceled_ctx_01", time.Second); ok || !errors.Is(err, context.Canceled) {
		t.Fatalf("Wait(pre-canceled) = (ok=%v, err=%v), want context.Canceled", ok, err)
	}
	if got := activeSlots(s); got != 0 {
		t.Fatalf("activeSlots() = %d, want 0", got)
	}

	// Dangling symlink pointing into scratch root (absolute and relative targets) must be rejected.
	if runtime.GOOS != "windows" {
		base := t.TempDir()
		dataDir := filepath.Join(base, "data")
		scratchRoot := filepath.Join(dataDir, "scratch")
		ws := filepath.Join(base, "workspace")
		if err := os.MkdirAll(scratchRoot, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(ws, 0o700); err != nil {
			t.Fatal(err)
		}
		absDangling := filepath.Join(ws, "abs-dangling-scratch")
		if err := os.Symlink(filepath.Join(scratchRoot, "future-session"), absDangling); err != nil {
			t.Fatal(err)
		}
		if err := RejectScratchPath(dataDir, absDangling); !errors.Is(err, ErrScratchWorkspace) {
			t.Fatalf("RejectScratchPath(abs dangling symlink) = %v, want ErrScratchWorkspace", err)
		}
		relDangling := filepath.Join(ws, "rel-dangling-scratch")
		if err := os.Symlink(filepath.Join("..", "data", "scratch", "future-rel"), relDangling); err != nil {
			t.Fatal(err)
		}
		if err := RejectScratchPath(dataDir, filepath.Join(relDangling, "nested")); !errors.Is(err, ErrScratchWorkspace) {
			t.Fatalf("RejectScratchPath(rel dangling symlink child) = %v, want ErrScratchWorkspace", err)
		}
	}
}
