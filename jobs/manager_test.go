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

package jobs

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	base, err := os.MkdirTemp("", "mcp-app-kit-jobs-env-*")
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

func waitForDone(t *testing.T, m *Manager, id string) Snapshot {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		snap, ok := m.Status(id)
		if !ok {
			t.Fatalf("job %q disappeared while waiting", id)
		}
		if snap.State != StateRunning {
			return snap
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for job %q to finish", id)
	return Snapshot{}
}

func TestManager_StartLogsAndComplete(t *testing.T) {
	t.Parallel()

	base := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	var tick atomic.Int64
	mgr := NewManager(Options{
		Clock: func() time.Time {
			return base.Add(time.Duration(tick.Add(1)) * time.Second)
		},
	})
	defer mgr.Close()

	logReady := make(chan struct{})
	release := make(chan struct{})

	started, err := mgr.Start(context.Background(), "consolidate", func(ctx context.Context, rep *Reporter) (any, error) {
		rep.Log("step 1")
		rep.Logf("step %d", 2)
		close(logReady)
		<-release
		return map[string]int{"processed": 42}, nil
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	if started.ID == "" {
		t.Fatal("expected non-empty job ID")
	}
	if started.Kind != "consolidate" {
		t.Fatalf("got kind %q, want %q", started.Kind, "consolidate")
	}
	if started.State != StateRunning {
		t.Fatalf("got initial state %q, want %q", started.State, StateRunning)
	}
	if started.FinishedAt != nil {
		t.Fatalf("expected nil FinishedAt while running, got %v", started.FinishedAt)
	}

	<-logReady
	mid, ok := mgr.Status(started.ID)
	if !ok {
		t.Fatalf("Status(%q) returned !ok", started.ID)
	}
	if mid.State != StateRunning {
		t.Fatalf("got mid state %q, want %q", mid.State, StateRunning)
	}
	if len(mid.Logs) != 2 || mid.Logs[0].Message != "step 1" || mid.Logs[1].Message != "step 2" {
		t.Fatalf("unexpected live logs: %+v", mid.Logs)
	}

	// Mutating returned snapshot must not affect internal state.
	mid.Logs[0].Message = "mutated"

	close(release)
	done := waitForDone(t, mgr, started.ID)
	if done.State != StateSucceeded {
		t.Fatalf("got state %q, want %q", done.State, StateSucceeded)
	}
	if done.FinishedAt == nil || !done.FinishedAt.After(done.StartedAt) {
		t.Fatalf("expected FinishedAt > StartedAt, got start=%v finish=%v", done.StartedAt, done.FinishedAt)
	}
	if done.Error != "" {
		t.Fatalf("unexpected error %q", done.Error)
	}
	if done.Logs[0].Message != "step 1" {
		t.Fatalf("snapshot mutation leaked into manager: got %q", done.Logs[0].Message)
	}
	resMap, ok := done.Result.(map[string]int)
	if !ok || resMap["processed"] != 42 {
		t.Fatalf("unexpected result: %#v", done.Result)
	}
}

func TestManager_BoundedLogBuffer(t *testing.T) {
	t.Parallel()

	mgr := NewManager(Options{MaxLogLines: 3})
	defer mgr.Close()

	started, err := mgr.Start(context.Background(), "noisy", func(ctx context.Context, rep *Reporter) (any, error) {
		for i := 1; i <= 10; i++ {
			rep.Logf("line-%d", i)
		}
		return nil, nil
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}

	done := waitForDone(t, mgr, started.ID)
	if done.DroppedLogs != 7 {
		t.Fatalf("got DroppedLogs=%d, want 7", done.DroppedLogs)
	}
	if len(done.Logs) != 3 {
		t.Fatalf("got %d log lines, want 3", len(done.Logs))
	}
	want := []string{"line-8", "line-9", "line-10"}
	for i, msg := range want {
		if done.Logs[i].Message != msg {
			t.Fatalf("log[%d]=%q, want %q", i, done.Logs[i].Message, msg)
		}
	}

	// List() must return log-free summaries while preserving metadata and DroppedLogs.
	list := mgr.List()
	if len(list) != 1 {
		t.Fatalf("got %d listed jobs, want 1", len(list))
	}
	if list[0].Logs != nil {
		t.Fatalf("List()[0].Logs = %+v, want nil", list[0].Logs)
	}
	if list[0].ID != started.ID || list[0].Kind != "noisy" || list[0].State != StateSucceeded || list[0].DroppedLogs != 7 {
		t.Fatalf("List()[0] summary mismatch: %+v", list[0])
	}
	if list[0].FinishedAt == nil {
		t.Fatal("List()[0].FinishedAt = nil, want non-nil")
	}
}

func TestManager_ListSummaryFieldsAndStatusLogs(t *testing.T) {
	t.Parallel()

	mgr := NewManager(Options{MaxLogLines: 5})
	defer mgr.Close()

	okSnap, err := mgr.Start(context.Background(), "ok-job", func(ctx context.Context, rep *Reporter) (any, error) {
		rep.Log("alpha")
		rep.Log("beta")
		return "result-val", nil
	})
	if err != nil {
		t.Fatalf("Start ok-job: %v", err)
	}
	waitForDone(t, mgr, okSnap.ID)

	failSnap, err := mgr.Start(context.Background(), "fail-job", func(ctx context.Context, rep *Reporter) (any, error) {
		for i := range 8 {
			rep.Logf("err-line-%d", i)
		}
		return nil, errors.New("boom")
	})
	if err != nil {
		t.Fatalf("Start fail-job: %v", err)
	}
	waitForDone(t, mgr, failSnap.ID)

	byID := make(map[string]Snapshot)
	for _, snap := range mgr.List() {
		if snap.Logs != nil {
			t.Fatalf("List() returned non-nil Logs for %q: %+v", snap.ID, snap.Logs)
		}
		byID[snap.ID] = snap
	}

	gotOK := byID[okSnap.ID]
	if gotOK.Kind != "ok-job" || gotOK.State != StateSucceeded || gotOK.Result != "result-val" || gotOK.DroppedLogs != 0 || gotOK.FinishedAt == nil {
		t.Fatalf("unexpected ok-job List summary: %+v", gotOK)
	}
	gotFail := byID[failSnap.ID]
	if gotFail.Kind != "fail-job" || gotFail.State != StateFailed || gotFail.Error != "boom" || gotFail.DroppedLogs != 3 || gotFail.FinishedAt == nil {
		t.Fatalf("unexpected fail-job List summary: %+v", gotFail)
	}

	// Status(id) must still return full bounded logs.
	fullOK, ok := mgr.Status(okSnap.ID)
	if !ok || len(fullOK.Logs) != 2 || fullOK.Logs[0].Message != "alpha" || fullOK.Logs[1].Message != "beta" {
		t.Fatalf("Status(ok-job) logs = %+v, want [alpha beta]", fullOK.Logs)
	}
	fullFail, ok := mgr.Status(failSnap.ID)
	if !ok || len(fullFail.Logs) != 5 || fullFail.DroppedLogs != 3 {
		t.Fatalf("Status(fail-job) = len=%d dropped=%d, want len=5 dropped=3", len(fullFail.Logs), fullFail.DroppedLogs)
	}
}

func TestManager_ConcurrencyLimit(t *testing.T) {
	t.Parallel()

	t.Run("default max concurrent", func(t *testing.T) {
		t.Parallel()

		mgr := NewManager(Options{})
		defer mgr.Close()

		release := make(chan struct{})
		for i := range DefaultMaxConcurrent {
			if _, err := mgr.Start(context.Background(), fmt.Sprintf("default-%d", i), func(ctx context.Context, rep *Reporter) (any, error) {
				<-release
				return nil, nil
			}); err != nil {
				t.Fatalf("Start %d failed: %v", i, err)
			}
		}

		if _, err := mgr.Start(context.Background(), "overflow", func(ctx context.Context, rep *Reporter) (any, error) {
			return nil, nil
		}); !errors.Is(err, ErrConcurrencyLimit) {
			t.Fatalf("Start beyond DefaultMaxConcurrent returned %v, want ErrConcurrencyLimit", err)
		}

		close(release)
	})

	t.Run("custom limit and slot recovery", func(t *testing.T) {
		t.Parallel()

		mgr := NewManager(Options{MaxConcurrent: 2})
		defer mgr.Close()

		release1 := make(chan struct{})
		release2 := make(chan struct{})

		j1, err := mgr.Start(context.Background(), "one", func(ctx context.Context, rep *Reporter) (any, error) {
			<-release1
			return nil, nil
		})
		if err != nil {
			t.Fatalf("Start j1: %v", err)
		}
		j2, err := mgr.Start(context.Background(), "two", func(ctx context.Context, rep *Reporter) (any, error) {
			<-release2
			return nil, nil
		})
		if err != nil {
			t.Fatalf("Start j2: %v", err)
		}

		if _, err := mgr.Start(context.Background(), "three", func(ctx context.Context, rep *Reporter) (any, error) {
			return nil, nil
		}); !errors.Is(err, ErrConcurrencyLimit) {
			t.Fatalf("Start j3 returned %v, want ErrConcurrencyLimit", err)
		}

		// Finishing j1 frees a slot for j3.
		close(release1)
		waitForDone(t, mgr, j1.ID)

		j3, err := mgr.Start(context.Background(), "three", func(ctx context.Context, rep *Reporter) (any, error) {
			return "ok", nil
		})
		if err != nil {
			t.Fatalf("Start j3 after slot freed: %v", err)
		}
		waitForDone(t, mgr, j3.ID)

		close(release2)
		waitForDone(t, mgr, j2.ID)
	})

	t.Run("concurrent racers never exceed MaxConcurrent", func(t *testing.T) {
		t.Parallel()

		const limit = 3
		mgr := NewManager(Options{MaxConcurrent: limit})
		defer mgr.Close()

		var active atomic.Int32
		var peak atomic.Int32
		var accepted atomic.Int32
		var rejected atomic.Int32

		var wg sync.WaitGroup
		for i := range 24 {
			wg.Add(1)
			go func(id int) {
				defer wg.Done()
				_, err := mgr.Start(context.Background(), fmt.Sprintf("racer-%d", id), func(ctx context.Context, rep *Reporter) (any, error) {
					cur := active.Add(1)
					for {
						prev := peak.Load()
						if cur <= prev || peak.CompareAndSwap(prev, cur) {
							break
						}
					}
					time.Sleep(10 * time.Millisecond)
					active.Add(-1)
					return nil, nil
				})
				switch {
				case err == nil:
					accepted.Add(1)
				case errors.Is(err, ErrConcurrencyLimit):
					rejected.Add(1)
				default:
					t.Errorf("Start(%d) unexpected error: %v", id, err)
				}
			}(i)
		}
		wg.Wait()
		mgr.Close()

		if got := peak.Load(); got > limit {
			t.Fatalf("peak concurrent jobs = %d, exceeded MaxConcurrent=%d", got, limit)
		}
		if accepted.Load() == 0 {
			t.Fatal("expected at least one accepted job")
		}
		if accepted.Load()+rejected.Load() != 24 {
			t.Fatalf("accepted(%d) + rejected(%d) != 24", accepted.Load(), rejected.Load())
		}
	})
}

func TestManager_BoundedHistoryEvictsOldestFinishedOnly(t *testing.T) {
	t.Parallel()

	mgr := NewManager(Options{MaxHistory: 3})
	defer mgr.Close()

	// Start a long-running job first; it must never be evicted while running.
	releaseRunning := make(chan struct{})
	runningSnap, err := mgr.Start(context.Background(), "long", func(ctx context.Context, rep *Reporter) (any, error) {
		<-releaseRunning
		return "done", nil
	})
	if err != nil {
		t.Fatalf("Start running job failed: %v", err)
	}

	// Run 5 quick jobs sequentially so finish order is deterministic.
	finishedIDs := make([]string, 0, 5)
	for i := range 5 {
		snap, err := mgr.Start(context.Background(), fmt.Sprintf("quick-%d", i), func(ctx context.Context, rep *Reporter) (any, error) {
			return i, nil
		})
		if err != nil {
			t.Fatalf("Start quick-%d failed: %v", i, err)
		}
		waitForDone(t, mgr, snap.ID)
		finishedIDs = append(finishedIDs, snap.ID)
	}

	// Oldest two finished jobs must be evicted.
	for _, evictedID := range finishedIDs[:2] {
		if _, ok := mgr.Status(evictedID); ok {
			t.Fatalf("expected finished job %q to be evicted", evictedID)
		}
	}
	// Newest three finished jobs must be retained.
	for _, keptID := range finishedIDs[2:] {
		if _, ok := mgr.Status(keptID); !ok {
			t.Fatalf("expected finished job %q to be retained", keptID)
		}
	}
	// Running job must still be present and running.
	gotRunning, ok := mgr.Status(runningSnap.ID)
	if !ok || gotRunning.State != StateRunning {
		t.Fatalf("expected running job %q intact, got ok=%v state=%q", runningSnap.ID, ok, gotRunning.State)
	}

	close(releaseRunning)
	waitForDone(t, mgr, runningSnap.ID)

	// Finishing the running job evicts finishedIDs[2], keeping total finished == 3.
	if _, ok := mgr.Status(finishedIDs[2]); ok {
		t.Fatalf("expected %q to be evicted after long job finished", finishedIDs[2])
	}
	if len(mgr.List()) != 3 {
		t.Fatalf("got %d tracked jobs, want 3", len(mgr.List()))
	}
}

func TestManager_CancelAndFailures(t *testing.T) {
	t.Parallel()

	mgr := NewManager(Options{})
	defer mgr.Close()

	// 1. Cancel running job -> StateCancelled.
	started, err := mgr.Start(context.Background(), "cancellable", func(ctx context.Context, rep *Reporter) (any, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	if _, err := mgr.Cancel(started.ID); err != nil {
		t.Fatalf("Cancel failed: %v", err)
	}
	done := waitForDone(t, mgr, started.ID)
	if done.State != StateCancelled {
		t.Fatalf("got state %q, want %q", done.State, StateCancelled)
	}
	if done.FinishedAt == nil {
		t.Fatal("expected FinishedAt to be set after cancellation")
	}

	// Cancelling an already-finished job returns its final snapshot cleanly.
	afterCancel, err := mgr.Cancel(started.ID)
	if err != nil {
		t.Fatalf("Cancel on finished job failed: %v", err)
	}
	if afterCancel.State != StateCancelled {
		t.Fatalf("got state %q, want %q", afterCancel.State, StateCancelled)
	}

	// Cancelling an unknown ID fails fast with ErrNotFound.
	if _, err := mgr.Cancel("job-does-not-exist"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("got err %v, want ErrNotFound", err)
	}

	// 2. Non-cancellation error -> StateFailed.
	failedSnap, err := mgr.Start(context.Background(), "boom", func(ctx context.Context, rep *Reporter) (any, error) {
		return nil, errors.New("disk full")
	})
	if err != nil {
		t.Fatalf("Start boom failed: %v", err)
	}
	failedDone := waitForDone(t, mgr, failedSnap.ID)
	if failedDone.State != StateFailed || failedDone.Error != "disk full" {
		t.Fatalf("got state=%q err=%q, want failed/'disk full'", failedDone.State, failedDone.Error)
	}

	// 3. DeadlineExceeded -> StateFailed (not StateCancelled).
	timeoutCtx, cancelTimeout := context.WithTimeout(context.Background(), 15*time.Millisecond)
	defer cancelTimeout()
	timedOutSnap, err := mgr.Start(timeoutCtx, "timeout", func(ctx context.Context, rep *Reporter) (any, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	})
	if err != nil {
		t.Fatalf("Start timeout failed: %v", err)
	}
	timedOutDone := waitForDone(t, mgr, timedOutSnap.ID)
	if timedOutDone.State != StateFailed {
		t.Fatalf("got state %q for DeadlineExceeded, want %q", timedOutDone.State, StateFailed)
	}
}

func TestManager_ValidationAndListOrdering(t *testing.T) {
	t.Parallel()

	base := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	var clockCalls atomic.Int64
	mgr := NewManager(Options{
		Clock: func() time.Time {
			// Intentionally return equal timestamps for the first two jobs to
			// verify sequence tie-breaking as well as timestamp ordering.
			n := clockCalls.Add(1)
			if n <= 2 {
				return base
			}
			return base.Add(time.Duration(n) * time.Second)
		},
	})
	defer mgr.Close()

	if _, err := mgr.Start(context.Background(), "nil-fn", nil); err == nil {
		t.Fatal("expected error for nil RunFunc")
	}
	//nolint:staticcheck // intentionally testing nil context guard
	if _, err := mgr.Start(nil, "nil-ctx", func(ctx context.Context, rep *Reporter) (any, error) {
		return nil, nil
	}); err == nil {
		t.Fatal("expected error for nil parent context")
	}

	release := make(chan struct{})
	j1, err := mgr.Start(context.Background(), "first", func(ctx context.Context, rep *Reporter) (any, error) {
		<-release
		return nil, nil
	})
	if err != nil {
		t.Fatalf("Start j1: %v", err)
	}
	j2, err := mgr.Start(context.Background(), "second", func(ctx context.Context, rep *Reporter) (any, error) {
		<-release
		return nil, nil
	})
	if err != nil {
		t.Fatalf("Start j2: %v", err)
	}
	j3, err := mgr.Start(context.Background(), "third", func(ctx context.Context, rep *Reporter) (any, error) {
		<-release
		return nil, nil
	})
	if err != nil {
		t.Fatalf("Start j3: %v", err)
	}

	list := mgr.List()
	if len(list) != 3 {
		t.Fatalf("got %d items, want 3", len(list))
	}
	wantOrder := []string{j3.ID, j2.ID, j1.ID}
	for i, wantID := range wantOrder {
		if list[i].ID != wantID {
			t.Fatalf("List()[%d].ID = %q, want %q", i, list[i].ID, wantID)
		}
	}

	close(release)
}

func TestManager_CloseCancelsAndWaits(t *testing.T) {
	t.Parallel()

	mgr := NewManager(Options{})

	var exited atomic.Int32
	started := make(chan struct{}, 3)
	for range 3 {
		if _, err := mgr.Start(context.Background(), "worker", func(ctx context.Context, rep *Reporter) (any, error) {
			started <- struct{}{}
			<-ctx.Done()
			time.Sleep(15 * time.Millisecond)
			exited.Add(1)
			return nil, ctx.Err()
		}); err != nil {
			t.Fatalf("Start worker failed: %v", err)
		}
	}
	for range 3 {
		<-started
	}

	mgr.Close()
	if got := exited.Load(); got != 3 {
		t.Fatalf("Close returned before all goroutines exited: exited=%d, want 3", got)
	}

	// Second Close is a safe no-op.
	mgr.Close()

	// Start after Close must fail fast with ErrClosed.
	if _, err := mgr.Start(context.Background(), "after-close", func(ctx context.Context, rep *Reporter) (any, error) {
		return nil, nil
	}); !errors.Is(err, ErrClosed) {
		t.Fatalf("Start after Close returned %v, want ErrClosed", err)
	}
}

func TestManager_ConcurrentStress(t *testing.T) {
	t.Parallel()

	mgr := NewManager(Options{
		MaxHistory:    10,
		MaxLogLines:   8,
		MaxConcurrent: 16,
	})
	defer mgr.Close()

	const workers = 16
	const jobsPerWorker = 10

	var wg sync.WaitGroup
	wg.Add(workers)
	for w := range workers {
		go func(workerID int) {
			defer wg.Done()
			for j := range jobsPerWorker {
				snap, err := mgr.Start(context.Background(), "stress", func(ctx context.Context, rep *Reporter) (any, error) {
					for line := range 15 {
						rep.Logf("w=%d j=%d line=%d", workerID, j, line)
						select {
						case <-ctx.Done():
							return nil, ctx.Err()
						default:
						}
					}
					if j%5 == 0 {
						return nil, errors.New("synthetic failure")
					}
					return workerID*100 + j, nil
				})
				if errors.Is(err, ErrConcurrencyLimit) {
					_ = mgr.List()
					continue
				}
				if err != nil {
					t.Errorf("Start failed: %v", err)
					return
				}
				if j%3 == 0 {
					_, _ = mgr.Cancel(snap.ID)
				}
				_, _ = mgr.Status(snap.ID)
				_ = mgr.List()
			}
		}(w)
	}
	wg.Wait()
	mgr.Close()

	finalList := mgr.List()
	if len(finalList) > 10 {
		t.Fatalf("expected at most MaxHistory=10 finished jobs after Close, got %d", len(finalList))
	}
	for _, snap := range finalList {
		if snap.State == StateRunning {
			t.Fatalf("job %q still marked running after Close", snap.ID)
		}
		if snap.Logs != nil {
			t.Fatalf("List() returned non-nil Logs for job %q", snap.ID)
		}
		full, ok := mgr.Status(snap.ID)
		if !ok {
			t.Fatalf("Status(%q) returned !ok for listed job", snap.ID)
		}
		if len(full.Logs) > 8 {
			t.Fatalf("job %q exceeded MaxLogLines=8: got %d", snap.ID, len(full.Logs))
		}
	}
}

func TestManager_ReporterStructuredProgressAndMetaIsolation(t *testing.T) {
	t.Parallel()

	// Nil reporter must be safe no-op.
	var nilRep *Reporter
	if got := nilRep.ID(); got != "" {
		t.Fatalf("nil Reporter.ID() = %q, want empty", got)
	}
	nilRep.SetStage("ignored")
	nilRep.SetProgress(0.5)
	nilRep.SetMeta("k", "v")

	mgr := NewManager(Options{})
	defer mgr.Close()

	phase1Ready := make(chan struct{})
	advancePhase2 := make(chan struct{})
	phase2Ready := make(chan struct{})
	finishJob := make(chan struct{})

	var reportedID atomic.Value
	started, err := mgr.Start(context.Background(), "sweep", func(ctx context.Context, rep *Reporter) (any, error) {
		reportedID.Store(rep.ID())
		rep.Log("starting sweep")
		rep.SetStage("scanning")
		rep.SetProgress(-0.5) // clamps to 0
		rep.SetMeta("files_total", 100)
		rep.SetMeta("backoff_ms", 250)
		close(phase1Ready)

		<-advancePhase2
		rep.SetStage("indexing")
		rep.SetProgress(0.42)
		rep.SetProgress(math.NaN()) // ignored
		rep.SetMeta("files_done", 42)
		close(phase2Ready)

		<-finishJob
		rep.SetStage("done")
		rep.SetProgress(2.5) // clamps to 1
		return "ok", nil
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}

	<-phase1Ready
	if got, _ := reportedID.Load().(string); got != started.ID {
		t.Fatalf("Reporter.ID() = %q, want %q", got, started.ID)
	}

	// Verify List() stays log-free while exposing Stage, Progress, and cloned Meta.
	list := mgr.List()
	if len(list) != 1 {
		t.Fatalf("List() len = %d, want 1", len(list))
	}
	if list[0].Logs != nil {
		t.Fatalf("List()[0].Logs = %+v, want nil", list[0].Logs)
	}
	if list[0].Stage != "scanning" {
		t.Fatalf("List()[0].Stage = %q, want %q", list[0].Stage, "scanning")
	}
	if list[0].Progress == nil || *list[0].Progress != 0 {
		t.Fatalf("List()[0].Progress = %v, want 0", list[0].Progress)
	}
	if list[0].Meta["files_total"] != 100 || list[0].Meta["backoff_ms"] != 250 {
		t.Fatalf("List()[0].Meta = %#v", list[0].Meta)
	}

	// Mutating returned snapshot's Meta and Progress must NOT affect internal state.
	list[0].Meta["files_total"] = -999
	list[0].Meta["injected"] = true
	*list[0].Progress = 0.99

	status1, ok := mgr.Status(started.ID)
	if !ok {
		t.Fatalf("Status(%q) returned !ok", started.ID)
	}
	if status1.Meta["files_total"] != 100 {
		t.Fatalf("Meta mutation leaked into manager: %#v", status1.Meta)
	}
	if _, exists := status1.Meta["injected"]; exists {
		t.Fatalf("injected key leaked into manager: %#v", status1.Meta)
	}
	if status1.Progress == nil || *status1.Progress != 0 {
		t.Fatalf("Progress mutation leaked into manager: %v", status1.Progress)
	}
	if len(status1.Logs) != 1 {
		t.Fatalf("Status() logs len = %d, want 1", len(status1.Logs))
	}

	close(advancePhase2)
	<-phase2Ready

	status2, ok := mgr.Status(started.ID)
	if !ok {
		t.Fatalf("Status(%q) returned !ok", started.ID)
	}
	if status2.Stage != "indexing" {
		t.Fatalf("Stage = %q, want indexing", status2.Stage)
	}
	if status2.Progress == nil || *status2.Progress != 0.42 {
		t.Fatalf("Progress = %v, want 0.42 (NaN should be ignored)", status2.Progress)
	}
	if status2.Meta["files_done"] != 42 {
		t.Fatalf("Meta[files_done] = %v, want 42", status2.Meta["files_done"])
	}

	close(finishJob)
	done := waitForDone(t, mgr, started.ID)
	if done.Stage != "done" {
		t.Fatalf("final Stage = %q, want done", done.Stage)
	}
	if done.Progress == nil || *done.Progress != 1 {
		t.Fatalf("final Progress = %v, want 1", done.Progress)
	}
}

func TestManager_MetaConcurrentRaceSafety(t *testing.T) {
	t.Parallel()

	mgr := NewManager(Options{})
	defer mgr.Close()

	started, err := mgr.Start(context.Background(), "meta-race", func(ctx context.Context, rep *Reporter) (any, error) {
		for i := range 200 {
			rep.SetStage(fmt.Sprintf("step-%d", i))
			rep.SetProgress(float64(i) / 200.0)
			rep.SetMeta("iter", i)
			rep.SetMeta("job_id", rep.ID())
		}
		return nil, nil
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}

	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 100 {
				if snap, ok := mgr.Status(started.ID); ok && snap.Meta != nil {
					snap.Meta["caller_write"] = "safe"
				}
				for _, s := range mgr.List() {
					if s.Meta != nil {
						s.Meta["list_write"] = "safe"
					}
				}
			}
		}()
	}
	wg.Wait()
	waitForDone(t, mgr, started.ID)
}
