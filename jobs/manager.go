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

// Package jobs provides a concurrency-safe, bounded background job runner for
// long-running MCP backend tasks that outlive individual RPC calls.
package jobs

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"sync"
	"time"
)

const (
	// DefaultMaxHistory is the default cap on retained finished jobs.
	DefaultMaxHistory = 50

	// DefaultMaxLogLines is the default cap on retained log entries per job.
	DefaultMaxLogLines = 500

	// DefaultMaxConcurrent is the default cap on simultaneously running jobs.
	DefaultMaxConcurrent = 8
)

var (
	// ErrNotFound is returned when a job ID does not exist in the manager.
	ErrNotFound = errors.New("jobs: job not found")

	// ErrClosed is returned when Start is called after the manager has been closed.
	ErrClosed = errors.New("jobs: manager closed")

	// ErrConcurrencyLimit is returned when Start would exceed MaxConcurrent running jobs.
	ErrConcurrencyLimit = errors.New("jobs: concurrency limit reached")
)

// State represents the lifecycle state of a background job.
type State string

const (
	// StateRunning indicates the job is currently executing.
	StateRunning State = "running"
	// StateSucceeded indicates the job completed without error.
	StateSucceeded State = "succeeded"
	// StateFailed indicates the job ended with a non-cancellation error.
	StateFailed State = "failed"
	// StateCancelled indicates the job was cancelled before completion.
	StateCancelled State = "cancelled"
)

// LogEntry is a single timestamped line emitted by a running job.
type LogEntry struct {
	Timestamp time.Time `json:"timestamp"`
	Message   string    `json:"message"`
}

// Snapshot is an immutable point-in-time view of a job's state, progress,
// metadata, and logs.
type Snapshot struct {
	ID          string         `json:"id"`
	Kind        string         `json:"kind,omitempty"`
	State       State          `json:"state"`
	Stage       string         `json:"stage,omitempty"`
	Progress    *float64       `json:"progress,omitempty"`
	Meta        map[string]any `json:"meta,omitempty"`
	StartedAt   time.Time      `json:"started_at"`
	FinishedAt  *time.Time     `json:"finished_at,omitempty"`
	Error       string         `json:"error,omitempty"`
	Result      any            `json:"result,omitempty"`
	Logs        []LogEntry     `json:"logs,omitempty"`
	DroppedLogs int            `json:"dropped_logs,omitempty"`
}

// RunFunc executes a background job. Implementations should observe ctx.Done()
// for cancellation and write progress lines through rep.
type RunFunc func(ctx context.Context, rep *Reporter) (any, error)

// Options configures a Manager. Zero or non-positive values fall back to
// package defaults.
type Options struct {
	MaxHistory    int
	MaxLogLines   int
	MaxConcurrent int
	Clock         func() time.Time
}

// Reporter appends timestamped progress logs and structured progress/metadata
// updates to a single job.
type Reporter struct {
	mgr *Manager
	job *jobRecord
}

// ID returns the unique identifier of the job associated with this reporter,
// or an empty string when r is nil.
func (r *Reporter) ID() string {
	if r == nil || r.job == nil {
		return ""
	}
	return r.job.id
}

// Log records a timestamped message in the job's bounded live log buffer,
// dropping the oldest line when the buffer reaches its capacity.
func (r *Reporter) Log(msg string) {
	if r == nil || r.mgr == nil || r.job == nil {
		return
	}
	r.mgr.appendLog(r.job, msg)
}

// Logf formats and records a timestamped message in the job's bounded live log
// buffer.
func (r *Reporter) Logf(format string, args ...any) {
	if r == nil || r.mgr == nil || r.job == nil {
		return
	}
	r.mgr.appendLog(r.job, fmt.Sprintf(format, args...))
}

// SetStage updates the job's current execution stage label.
func (r *Reporter) SetStage(stage string) {
	if r == nil || r.mgr == nil || r.job == nil {
		return
	}
	r.mgr.setStage(r.job, stage)
}

// SetProgress updates the job's fractional completion progress, clamped to
// [0, 1]. NaN values are ignored.
func (r *Reporter) SetProgress(progress float64) {
	if r == nil || r.mgr == nil || r.job == nil || math.IsNaN(progress) {
		return
	}
	switch {
	case progress < 0:
		progress = 0
	case progress > 1:
		progress = 1
	}
	r.mgr.setProgress(r.job, progress)
}

// SetMeta sets or updates a structured metadata entry on the job.
func (r *Reporter) SetMeta(key string, value any) {
	if r == nil || r.mgr == nil || r.job == nil {
		return
	}
	r.mgr.setMeta(r.job, key, value)
}

type jobRecord struct {
	id         string
	seq        uint64
	kind       string
	state      State
	stage      string
	progress   *float64
	meta       map[string]any
	startedAt  time.Time
	finishedAt *time.Time
	errMsg     string
	result     any
	cancel     context.CancelFunc

	// Circular buffer bounded to maxLogLines.
	logs        []LogEntry
	logHead     int
	logCount    int
	droppedLogs int
}

func (j *jobRecord) appendLogLocked(ts time.Time, msg string, maxLines int) {
	entry := LogEntry{
		Timestamp: ts,
		Message:   msg,
	}
	if len(j.logs) < maxLines {
		j.logs = append(j.logs, entry)
		j.logCount = len(j.logs)
		return
	}
	j.logs[j.logHead] = entry
	j.logHead = (j.logHead + 1) % maxLines
	j.droppedLogs++
}

func (j *jobRecord) snapshotLocked(includeLogs bool) Snapshot {
	snap := Snapshot{
		ID:          j.id,
		Kind:        j.kind,
		State:       j.state,
		Stage:       j.stage,
		StartedAt:   j.startedAt,
		Error:       j.errMsg,
		Result:      j.result,
		DroppedLogs: j.droppedLogs,
	}
	if j.progress != nil {
		p := *j.progress
		snap.Progress = &p
	}
	if len(j.meta) > 0 {
		snap.Meta = maps.Clone(j.meta)
	}
	if j.finishedAt != nil {
		ft := *j.finishedAt
		snap.FinishedAt = &ft
	}
	if includeLogs && j.logCount > 0 {
		logs := make([]LogEntry, j.logCount)
		if j.logHead == 0 {
			copy(logs, j.logs[:j.logCount])
		} else {
			tail := copy(logs, j.logs[j.logHead:])
			copy(logs[tail:], j.logs[:j.logHead])
		}
		snap.Logs = logs
	}
	return snap
}

// Manager coordinates polled, cancellable background jobs with bounded live
// log buffers and bounded finished-job history.
type Manager struct {
	mu            sync.RWMutex
	maxHistory    int
	maxLogLines   int
	maxConcurrent int
	clock         func() time.Time

	seq      uint64
	running  int
	closed   bool
	jobs     map[string]*jobRecord
	finished []string
	wg       sync.WaitGroup
}

// NewManager creates a Manager with the provided options.
func NewManager(opts Options) *Manager {
	maxHistory := opts.MaxHistory
	if maxHistory <= 0 {
		maxHistory = DefaultMaxHistory
	}
	maxLogLines := opts.MaxLogLines
	if maxLogLines <= 0 {
		maxLogLines = DefaultMaxLogLines
	}
	maxConcurrent := opts.MaxConcurrent
	if maxConcurrent <= 0 {
		maxConcurrent = DefaultMaxConcurrent
	}
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}
	return &Manager{
		maxHistory:    maxHistory,
		maxLogLines:   maxLogLines,
		maxConcurrent: maxConcurrent,
		clock:         clock,
		jobs:          make(map[string]*jobRecord),
	}
}

// Start launches fn in a background goroutine with a child context derived from
// parentCtx. Pass a server-lifetime context (not a single RPC request context)
// so the job outlives the triggering call and cancels cleanly on shutdown.
func (m *Manager) Start(parentCtx context.Context, kind string, fn RunFunc) (Snapshot, error) {
	if parentCtx == nil {
		return Snapshot{}, errors.New("jobs: parent context must not be nil")
	}
	if fn == nil {
		return Snapshot{}, errors.New("jobs: run function must not be nil")
	}

	var suffix [4]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return Snapshot{}, fmt.Errorf("jobs: generate job id: %w", err)
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return Snapshot{}, ErrClosed
	}
	if m.running >= m.maxConcurrent {
		running := m.running
		m.mu.Unlock()
		return Snapshot{}, fmt.Errorf("%w: %d jobs already running", ErrConcurrencyLimit, running)
	}

	m.seq++
	seq := m.seq
	id := fmt.Sprintf("job-%d-%s", seq, hex.EncodeToString(suffix[:]))
	jobCtx, cancel := context.WithCancel(parentCtx)

	rec := &jobRecord{
		id:        id,
		seq:       seq,
		kind:      kind,
		state:     StateRunning,
		startedAt: m.clock(),
		cancel:    cancel,
	}
	m.jobs[id] = rec
	m.running++
	m.wg.Add(1)
	snap := rec.snapshotLocked(false)
	m.mu.Unlock()

	go m.run(jobCtx, rec, fn)
	return snap, nil
}

func (m *Manager) run(jobCtx context.Context, rec *jobRecord, fn RunFunc) {
	defer m.wg.Done()
	defer rec.cancel()

	rep := &Reporter{mgr: m, job: rec}
	res, err := fn(jobCtx, rep)

	finishedAt := m.clock()

	m.mu.Lock()
	defer m.mu.Unlock()

	m.running--
	rec.finishedAt = &finishedAt
	switch {
	case err == nil:
		if errors.Is(jobCtx.Err(), context.Canceled) && res == nil {
			rec.state = StateCancelled
			rec.errMsg = context.Canceled.Error()
		} else {
			rec.state = StateSucceeded
			rec.result = res
		}
	case errors.Is(err, context.Canceled) || errors.Is(jobCtx.Err(), context.Canceled):
		rec.state = StateCancelled
		rec.errMsg = err.Error()
	default:
		rec.state = StateFailed
		rec.errMsg = err.Error()
	}

	m.finished = append(m.finished, rec.id)
	m.evictFinishedLocked()
}

func (m *Manager) evictFinishedLocked() {
	excess := len(m.finished) - m.maxHistory
	if excess <= 0 {
		return
	}
	for _, id := range m.finished[:excess] {
		delete(m.jobs, id)
	}
	remaining := copy(m.finished, m.finished[excess:])
	clear(m.finished[remaining:])
	m.finished = m.finished[:remaining]
}

func (m *Manager) appendLog(rec *jobRecord, msg string) {
	ts := m.clock()
	m.mu.Lock()
	rec.appendLogLocked(ts, msg, m.maxLogLines)
	m.mu.Unlock()
}

func (m *Manager) setStage(rec *jobRecord, stage string) {
	m.mu.Lock()
	rec.stage = stage
	m.mu.Unlock()
}

func (m *Manager) setProgress(rec *jobRecord, progress float64) {
	p := progress
	m.mu.Lock()
	rec.progress = &p
	m.mu.Unlock()
}

func (m *Manager) setMeta(rec *jobRecord, key string, value any) {
	m.mu.Lock()
	if rec.meta == nil {
		rec.meta = make(map[string]any)
	}
	rec.meta[key] = value
	m.mu.Unlock()
}

// Status returns a defensive copy of the job with the given ID.
func (m *Manager) Status(id string) (Snapshot, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	rec, ok := m.jobs[id]
	if !ok {
		return Snapshot{}, false
	}
	return rec.snapshotLocked(true), true
}

// Cancel requests cancellation of a running job and returns its current
// snapshot. If the job has already finished, Cancel returns its final snapshot
// without error. If the ID is unknown, Cancel returns an error wrapping
// ErrNotFound.
func (m *Manager) Cancel(id string) (Snapshot, error) {
	m.mu.Lock()
	rec, ok := m.jobs[id]
	if !ok {
		m.mu.Unlock()
		return Snapshot{}, fmt.Errorf("%w: %s", ErrNotFound, id)
	}
	var cancel context.CancelFunc
	if rec.state == StateRunning {
		cancel = rec.cancel
	}
	snap := rec.snapshotLocked(true)
	m.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	return snap, nil
}

// List returns log-free summary snapshots of all tracked jobs (running and
// retained finished jobs), ordered newest first. Logs is always nil in the
// returned snapshots; call Status(id) to retrieve full logs for a single job.
func (m *Manager) List() []Snapshot {
	m.mu.RLock()
	defer m.mu.RUnlock()

	records := make([]*jobRecord, 0, len(m.jobs))
	for _, rec := range m.jobs {
		records = append(records, rec)
	}
	slices.SortFunc(records, func(a, b *jobRecord) int {
		if c := b.startedAt.Compare(a.startedAt); c != 0 {
			return c
		}
		return cmp.Compare(b.seq, a.seq)
	})

	out := make([]Snapshot, len(records))
	for i, rec := range records {
		out[i] = rec.snapshotLocked(false)
	}
	return out
}

// Close marks the manager closed, cancels all running jobs, and blocks until
// every active job goroutine has exited. Calling Close more than once is safe.
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	cancels := make([]context.CancelFunc, 0, len(m.jobs))
	for _, rec := range m.jobs {
		if rec.state == StateRunning && rec.cancel != nil {
			cancels = append(cancels, rec.cancel)
		}
	}
	m.mu.Unlock()

	for _, cancel := range cancels {
		cancel()
	}
	m.wg.Wait()
}
