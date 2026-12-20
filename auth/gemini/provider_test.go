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

package gemini_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/danicat/mcp-app-kit/auth"
	"github.com/danicat/mcp-app-kit/auth/gemini"
	"google.golang.org/genai"
)

func TestProviderClassify(t *testing.T) {
	p := gemini.NewProvider()
	snap := auth.NewSnapshot(map[string]string{
		auth.EnvUseEnterprise: "true",
		auth.EnvCloudProject:  "demo-project",
	}, p)

	status := p.Classify(snap)
	if !status.Configured || status.Backend != auth.BackendEnterprise || status.Location != "global" {
		t.Fatalf("unexpected status: %+v", status)
	}
}

func TestProviderAPIKeyNewClientAndProbe(t *testing.T) {
	// Ensure host process environment variables do not override Snapshot values.
	t.Setenv(auth.EnvGeminiAPIKey, "host-env-dummy-value")
	t.Setenv(auth.EnvGoogleAPIKey, "other-host-env-dummy")
	t.Setenv(auth.EnvUseEnterprise, "true")
	t.Setenv(auth.EnvCloudProject, "wrong-host-project")

	const expectedSecret = "test-secret-value"
	var gotAPIKey string
	var gotPath string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAPIKey = r.Header.Get("x-goog-api-key")
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"models":[]}`))
	}))
	defer srv.Close()

	p := gemini.NewProvider(
		gemini.WithBaseURL(srv.URL+"/"),
		gemini.WithHTTPClient(srv.Client()),
	)
	snap := auth.NewSnapshot(map[string]string{
		auth.EnvGeminiAPIKey: expectedSecret,
	}, p)

	if err := p.Probe(context.Background(), snap); err != nil {
		t.Fatalf("Probe failed: %v", err)
	}
	if gotAPIKey != expectedSecret {
		t.Fatalf("x-goog-api-key = %q, want %q", gotAPIKey, expectedSecret)
	}
	if !strings.Contains(gotPath, "/models") {
		t.Fatalf("unexpected request path %q", gotPath)
	}
}

func TestProviderAPIKeyProbeErrorNeverLeaksSecrets(t *testing.T) {
	const secret = "test-secret-value"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"code":403,"message":"denied for test-secret-value at https://example.test/v1?key=another-dummy-secret with x-goog-api-key: extra-secret"}}`))
	}))
	defer srv.Close()

	p := gemini.NewProvider(
		gemini.WithBaseURL(srv.URL+"/"),
		gemini.WithHTTPClient(srv.Client()),
	)
	snap := auth.NewSnapshot(map[string]string{
		auth.EnvGeminiAPIKey: secret,
	}, p)

	err := p.Probe(context.Background(), snap)
	if err == nil {
		t.Fatal("expected error from HTTP 403 probe")
	}
	msg := err.Error()
	for _, leaked := range []string{secret, "another-dummy-secret", "extra-secret", "example.test", "?key="} {
		if strings.Contains(msg, leaked) {
			t.Fatalf("error leaked %q: %s", leaked, msg)
		}
	}
	if !strings.Contains(msg, "403") {
		t.Fatalf("expected HTTP 403 status in error: %s", msg)
	}
}

func TestProviderEnterpriseNewClientAndProbe(t *testing.T) {
	// Host API key must be ignored when Snapshot selects Enterprise mode.
	t.Setenv(auth.EnvGeminiAPIKey, "host-env-dummy-value")

	var gotAPIKey string
	var gotPath string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAPIKey = r.Header.Get("x-goog-api-key")
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"publisherModels":[]}`))
	}))
	defer srv.Close()

	p := gemini.NewProvider(
		gemini.WithBaseURL(srv.URL+"/"),
		gemini.WithHTTPClient(srv.Client()),
	)
	snap := auth.NewSnapshot(map[string]string{
		auth.EnvUseEnterprise: "true",
		auth.EnvCloudProject:  "demo-enterprise-proj",
		auth.EnvCloudLocation: "us-central1",
	}, p)

	if err := p.Probe(context.Background(), snap); err != nil {
		t.Fatalf("Enterprise Probe failed: %v", err)
	}
	if gotAPIKey != "" {
		t.Fatalf("expected no x-goog-api-key header in Enterprise mode, got %q", gotAPIKey)
	}
	if !strings.Contains(gotPath, "models") {
		t.Fatalf("expected Vertex models endpoint path, got %q", gotPath)
	}
}

func TestProviderEnterpriseProbeErrorNeverLeaksTokens(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"code":401,"message":"invalid Authorization: Bearer dummy-access-token"}}`))
	}))
	defer srv.Close()

	p := gemini.NewProvider(
		gemini.WithBaseURL(srv.URL+"/"),
		gemini.WithHTTPClient(srv.Client()),
	)
	snap := auth.NewSnapshot(map[string]string{
		auth.EnvUseEnterprise: "true",
		auth.EnvCloudProject:  "demo-enterprise-proj",
		auth.EnvCloudLocation: "global",
	}, p)

	err := p.Probe(context.Background(), snap)
	if err == nil {
		t.Fatal("expected error from HTTP 401 enterprise probe")
	}
	msg := err.Error()
	for _, leaked := range []string{"dummy-access-token", "Bearer"} {
		if strings.Contains(msg, leaked) {
			t.Fatalf("error leaked %q: %s", leaked, msg)
		}
	}
	if !strings.Contains(msg, "401") {
		t.Fatalf("expected HTTP 401 status in error: %s", msg)
	}
}

func TestProviderProbeNetworkAndCustomErrorsNeverLeakSecrets(t *testing.T) {
	t.Run("network error strips raw URL and query string", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
		}))
		closedURL := srv.URL + "/?key=dummy-query-secret"
		client := srv.Client()
		srv.Close()

		p := gemini.NewProvider(
			gemini.WithBaseURL(closedURL),
			gemini.WithHTTPClient(client),
		)
		snap := auth.NewSnapshot(map[string]string{
			auth.EnvGeminiAPIKey: "test-secret-value",
		}, p)

		err := p.Probe(context.Background(), snap)
		if err == nil {
			t.Fatal("expected network error against closed server")
		}
		for _, leaked := range []string{"dummy-query-secret", "test-secret-value", "?key="} {
			if strings.Contains(err.Error(), leaked) {
				t.Fatalf("network error leaked %q: %s", leaked, err.Error())
			}
		}
	})

	t.Run("custom probe error never echoes raw message", func(t *testing.T) {
		p := gemini.NewProvider(
			gemini.WithProbeFunc(func(context.Context, *genai.Client) error {
				return errors.New("upstream failed with test-secret-value")
			}),
		)
		snap := auth.NewSnapshot(map[string]string{
			auth.EnvGeminiAPIKey: "test-secret-value",
		}, p)

		err := p.Probe(context.Background(), snap)
		if err == nil {
			t.Fatal("expected error from failing custom probe")
		}
		if strings.Contains(err.Error(), "test-secret-value") {
			t.Fatalf("custom probe error leaked secret: %s", err.Error())
		}
	})

	t.Run("deadline exceeded preserved", func(t *testing.T) {
		p := gemini.NewProvider(
			gemini.WithProbeFunc(func(context.Context, *genai.Client) error {
				return context.DeadlineExceeded
			}),
		)
		snap := auth.NewSnapshot(map[string]string{
			auth.EnvGeminiAPIKey: "test-secret-value",
		}, p)

		err := p.Probe(context.Background(), snap)
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("err = %v, want context.DeadlineExceeded", err)
		}
	})
}

func TestProviderUnconfiguredFailsFast(t *testing.T) {
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	p := gemini.NewProvider(
		gemini.WithBaseURL(srv.URL+"/"),
		gemini.WithHTTPClient(srv.Client()),
	)
	snap := auth.NewSnapshot(nil, p)

	if _, err := p.NewClient(context.Background(), snap); err == nil {
		t.Fatal("expected NewClient to fail for unconfigured snapshot")
	}
	if err := p.Probe(context.Background(), snap); err == nil {
		t.Fatal("expected Probe to fail for unconfigured snapshot")
	}
	if called {
		t.Fatal("expected no HTTP request for unconfigured snapshot")
	}
}

func TestProviderProbeRateLimitedWrapsSentinel(t *testing.T) {
	const secret = "test-secret-value"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"quota exceeded for test-secret-value at https://example.test/v1?key=another-dummy-secret"}}`))
	}))
	defer srv.Close()

	p := gemini.NewProvider(
		gemini.WithBaseURL(srv.URL+"/"),
		gemini.WithHTTPClient(srv.Client()),
	)
	snap := auth.NewSnapshot(map[string]string{
		auth.EnvGeminiAPIKey: secret,
	}, p)

	err := p.Probe(context.Background(), snap)
	if !errors.Is(err, gemini.ErrRateLimited) {
		t.Fatalf("Probe err = %v, want errors.Is(err, gemini.ErrRateLimited)", err)
	}
	msg := err.Error()
	if !strings.Contains(msg, "429") {
		t.Fatalf("expected HTTP 429 in error: %s", msg)
	}
	for _, leaked := range []string{secret, "another-dummy-secret", "example.test", "?key="} {
		if strings.Contains(msg, leaked) {
			t.Fatalf("rate-limit error leaked %q: %s", leaked, msg)
		}
	}
}

type fakeTimeoutErr struct{}

func (fakeTimeoutErr) Error() string   { return "dial timeout with dummy-secret-token" }
func (fakeTimeoutErr) Timeout() bool   { return true }
func (fakeTimeoutErr) Temporary() bool { return true }

func TestClassifyError(t *testing.T) {
	if err := gemini.ClassifyError("generate", auth.BackendAPIKey, nil); err != nil {
		t.Fatalf("ClassifyError(nil) = %v, want nil", err)
	}

	cases := []struct {
		name         string
		op           string
		backend      auth.Backend
		err          error
		wantTarget   error
		wantContains []string
		forbid       []string
	}{
		{
			name:         "http 401 api key",
			op:           "generate content",
			backend:      auth.BackendAPIKey,
			err:          genai.APIError{Code: http.StatusUnauthorized, Message: "bad key dummy-secret-401"},
			wantContains: []string{"generate content", "401", "API key"},
			forbid:       []string{"dummy-secret-401"},
		},
		{
			name:         "http 401 enterprise",
			op:           "generate content",
			backend:      auth.BackendEnterprise,
			err:          &genai.APIError{Code: http.StatusUnauthorized, Message: "invalid Bearer dummy-token-401"},
			wantContains: []string{"generate content", "401", "Google Cloud credentials"},
			forbid:       []string{"dummy-token-401", "Bearer"},
		},
		{
			name:         "http 403 api key",
			op:           "list models",
			backend:      auth.BackendAPIKey,
			err:          genai.APIError{Code: http.StatusForbidden, Message: "denied for ?key=dummy-secret-403"},
			wantContains: []string{"list models", "403"},
			forbid:       []string{"dummy-secret-403", "?key="},
		},
		{
			name:         "http 403 enterprise",
			op:           "list models",
			backend:      auth.BackendEnterprise,
			err:          genai.APIError{Code: http.StatusForbidden, Message: "denied for dummy-ent-403"},
			wantContains: []string{"list models", "403", "project"},
			forbid:       []string{"dummy-ent-403"},
		},
		{
			name:         "http 404",
			op:           "generate content",
			backend:      auth.BackendAPIKey,
			err:          genai.APIError{Code: http.StatusNotFound, Message: "missing dummy-secret-404"},
			wantContains: []string{"404"},
			forbid:       []string{"dummy-secret-404"},
		},
		{
			name:         "http 429 wraps ErrRateLimited",
			op:           "generate content",
			backend:      auth.BackendAPIKey,
			err:          genai.APIError{Code: http.StatusTooManyRequests, Status: "RESOURCE_EXHAUSTED", Message: "quota for dummy-secret-429"},
			wantTarget:   gemini.ErrRateLimited,
			wantContains: []string{"429"},
			forbid:       []string{"dummy-secret-429"},
		},
		{
			name:         "RESOURCE_EXHAUSTED status without code wraps ErrRateLimited",
			op:           "generate content",
			backend:      auth.BackendEnterprise,
			err:          genai.APIError{Status: "RESOURCE_EXHAUSTED", Message: "quota for dummy-secret-quota"},
			wantTarget:   gemini.ErrRateLimited,
			wantContains: []string{"RESOURCE_EXHAUSTED"},
			forbid:       []string{"dummy-secret-quota"},
		},
		{
			name:         "http 500 upstream error",
			op:           "generate content",
			backend:      auth.BackendAPIKey,
			err:          genai.APIError{Code: http.StatusInternalServerError, Message: "internal trace dummy-secret-500"},
			wantContains: []string{"500", "upstream service error"},
			forbid:       []string{"dummy-secret-500", "internal trace"},
		},
		{
			name:         "context deadline exceeded",
			op:           "generate content",
			backend:      auth.BackendAPIKey,
			err:          context.DeadlineExceeded,
			wantTarget:   context.DeadlineExceeded,
			wantContains: []string{"timed out"},
		},
		{
			name:         "context canceled",
			op:           "generate content",
			backend:      auth.BackendEnterprise,
			err:          context.Canceled,
			wantTarget:   context.Canceled,
			wantContains: []string{"canceled"},
		},
		{
			name:    "url error strips query key",
			op:      "generate content",
			backend: auth.BackendAPIKey,
			err: &url.Error{
				Op:  "Post",
				URL: "https://generativelanguage.googleapis.com/v1beta/models?key=dummy-query-secret",
				Err: errors.New("connection refused with header x-goog-api-key: dummy-header-secret"),
			},
			wantContains: []string{"network request error"},
			forbid:       []string{"dummy-query-secret", "dummy-header-secret", "?key=", "googleapis.com"},
		},
		{
			name:    "url timeout error wraps deadline exceeded without leaking URL",
			op:      "generate content",
			backend: auth.BackendAPIKey,
			err: &url.Error{
				Op:  "Get",
				URL: "https://example.test/v1?key=dummy-timeout-secret",
				Err: fakeTimeoutErr{},
			},
			wantTarget:   context.DeadlineExceeded,
			wantContains: []string{"timed out"},
			forbid:       []string{"dummy-timeout-secret", "dummy-secret-token", "?key=", "example.test"},
		},
		{
			name:         "generic error never echoes secret",
			op:           "",
			backend:      auth.BackendAPIKey,
			err:          errors.New("raw error leaking dummy-raw-secret"),
			wantContains: []string{"Gemini request failed"},
			forbid:       []string{"dummy-raw-secret", "raw error"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := gemini.ClassifyError(tc.op, tc.backend, tc.err)
			if got == nil {
				t.Fatal("expected non-nil classified error")
			}
			if tc.wantTarget != nil && !errors.Is(got, tc.wantTarget) {
				t.Fatalf("ClassifyError() = %v, want errors.Is(..., %v)", got, tc.wantTarget)
			}
			msg := got.Error()
			for _, sub := range tc.wantContains {
				if !strings.Contains(msg, sub) {
					t.Errorf("error %q missing %q", msg, sub)
				}
			}
			for _, leaked := range tc.forbid {
				if strings.Contains(msg, leaked) {
					t.Errorf("error %q leaked forbidden text %q", msg, leaked)
				}
			}
		})
	}
}
