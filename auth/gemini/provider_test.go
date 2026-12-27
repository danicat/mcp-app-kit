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
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/danicat/mcp-app-kit/auth"
	"github.com/danicat/mcp-app-kit/auth/gemini"
	"google.golang.org/genai"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func offlineHTTPClient(t *testing.T) *http.Client {
	t.Helper()
	return &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			t.Errorf("unexpected live HTTP request to %s", r.URL.Redacted())
			return nil, errors.New("live HTTP requests are forbidden in unit tests")
		}),
	}
}

func isolateTestEnv(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	home := filepath.Join(base, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatalf("mkdir isolated home: %v", err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(base, "xdg-config"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(base, "xdg-cache"))
	t.Setenv("LOCALAPPDATA", filepath.Join(base, "localappdata"))
	t.Setenv("APPDATA", filepath.Join(base, "appdata"))
	for _, key := range []string{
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
		t.Setenv(key, "")
	}
	return home
}

func TestProviderAPIKeyNewClientAndProbe(t *testing.T) {
	isolateTestEnv(t)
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
	isolateTestEnv(t)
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
	isolateTestEnv(t)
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
	isolateTestEnv(t)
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
	isolateTestEnv(t)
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
			gemini.WithHTTPClient(offlineHTTPClient(t)),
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
			gemini.WithHTTPClient(offlineHTTPClient(t)),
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
	isolateTestEnv(t)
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
	isolateTestEnv(t)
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
	isolateTestEnv(t)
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

func TestValidateModelID(t *testing.T) {
	isolateTestEnv(t)
	valid := []struct {
		in   string
		want string
	}{
		{"fake-model-alpha", "fake-model-alpha"},
		{"fake-model-beta", "fake-model-beta"},
		{"fake-model-gamma", "fake-model-gamma"},
		{"  models/fake-model-beta  ", "models/fake-model-beta"},
		{"publishers/google/models/fake-model-gamma", "publishers/google/models/fake-model-gamma"},
		{"tunedModels/my-custom-model-v1.2", "tunedModels/my-custom-model-v1.2"},
		{"projects/demo-proj/locations/us-central1/models/custom_model@001", "projects/demo-proj/locations/us-central1/models/custom_model@001"},
		{strings.Repeat("a", 256), strings.Repeat("a", 256)},
	}
	for _, tc := range valid {
		got, err := gemini.ValidateModelID(tc.in)
		if err != nil {
			t.Errorf("ValidateModelID(%q) error = %v, want nil", tc.in, err)
		}
		if got != tc.want {
			t.Errorf("ValidateModelID(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	invalid := []string{
		"",
		"   ",
		"fake model",
		"fake\tmodel",
		"fake\nmodel",
		"fake\x00model",
		"fake\x7fmodel",
		"fake-model?key=test",
		"fake-model#frag",
		"models/../secret",
		"fake..model",
		strings.Repeat("a", 257),
	}
	for _, raw := range invalid {
		if got, err := gemini.ValidateModelID(raw); err == nil {
			t.Errorf("ValidateModelID(%q) = %q, want error", raw, got)
		}
	}
}

func TestProviderTestModel(t *testing.T) {
	isolateTestEnv(t)
	t.Run("valid API key and 200 response verifies model paths verbatim", func(t *testing.T) {
		const secret = "test-secret-value"
		cases := []struct {
			input     string
			wantModel string
			wantPath  string
		}{
			{"  fake-model-alpha  ", "fake-model-alpha", "/v1/models/fake-model-alpha"},
			{"fake-model-beta", "fake-model-beta", "/v1/models/fake-model-beta"},
			{"fake-model-gamma", "fake-model-gamma", "/v1/models/fake-model-gamma"},
			{"models/fake-model-beta", "models/fake-model-beta", "/v1/models/fake-model-beta"},
			{"publishers/google/models/fake-model-gamma", "publishers/google/models/fake-model-gamma", "/v1/models/publishers/google/models/fake-model-gamma"},
		}
		for _, tc := range cases {
			t.Run(tc.wantModel, func(t *testing.T) {
				var gotAPIKey string
				var gotPath string

				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					gotAPIKey = r.Header.Get("x-goog-api-key")
					gotPath = r.URL.Path
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"name":"models/` + tc.wantModel + `"}`))
				}))
				defer srv.Close()

				opts := []gemini.Option{
					gemini.WithBaseURL(srv.URL + "/"),
					gemini.WithHTTPClient(srv.Client()),
				}
				snap := auth.NewSnapshot(map[string]string{
					auth.EnvGeminiAPIKey: secret,
				}, gemini.NewProvider(opts...))

				res, err := gemini.TestModel(context.Background(), snap, tc.input, opts...)
				if err != nil {
					t.Fatalf("TestModel(%q) failed: %v", tc.input, err)
				}
				if !res.Verified {
					t.Fatalf("res.Verified = false, want true: %+v", res)
				}
				if res.Model != tc.wantModel {
					t.Fatalf("res.Model = %q, want %q", res.Model, tc.wantModel)
				}
				if res.Backend != auth.BackendAPIKey {
					t.Fatalf("res.Backend = %q, want %q", res.Backend, auth.BackendAPIKey)
				}
				if res.LatencyMS < 0 {
					t.Fatalf("res.LatencyMS = %d, want >= 0", res.LatencyMS)
				}
				if gotAPIKey != secret {
					t.Fatalf("x-goog-api-key = %q, want %q", gotAPIKey, secret)
				}
				if gotPath != tc.wantPath {
					t.Fatalf("request path = %q, want exact %q", gotPath, tc.wantPath)
				}
			})
		}
	})

	t.Run("Enterprise ADC over HTTP verifies model paths verbatim without API key header", func(t *testing.T) {
		t.Setenv(auth.EnvGeminiAPIKey, "host-env-dummy-value")
		cases := []struct {
			input     string
			wantModel string
			wantPath  string
		}{
			{"  fake-model-alpha  ", "fake-model-alpha", "/v1beta1/publishers/google/models/fake-model-alpha"},
			{"fake-model-beta", "fake-model-beta", "/v1beta1/publishers/google/models/fake-model-beta"},
			{"fake-model-gamma", "fake-model-gamma", "/v1beta1/publishers/google/models/fake-model-gamma"},
			{"models/fake-model-beta", "models/fake-model-beta", "/v1beta1/projects/demo-proj/locations/global/models/fake-model-beta"},
			{"publishers/google/models/fake-model-gamma", "publishers/google/models/fake-model-gamma", "/v1beta1/publishers/google/models/fake-model-gamma"},
		}
		for _, tc := range cases {
			t.Run(tc.wantModel, func(t *testing.T) {
				var gotAPIKey string
				var gotPath string

				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					gotAPIKey = r.Header.Get("x-goog-api-key")
					gotPath = r.URL.Path
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"name":"` + tc.wantModel + `"}`))
				}))
				defer srv.Close()

				opts := []gemini.Option{
					gemini.WithBaseURL(srv.URL + "/"),
					gemini.WithHTTPClient(srv.Client()),
				}
				snap := auth.NewSnapshot(map[string]string{
					auth.EnvUseEnterprise: "true",
					auth.EnvCloudProject:  "demo-proj",
					auth.EnvCloudLocation: "global",
				}, gemini.NewProvider(opts...))

				res, err := gemini.TestModel(context.Background(), snap, tc.input, opts...)
				if err != nil {
					t.Fatalf("Enterprise TestModel(%q) failed: %v", tc.input, err)
				}
				if !res.Verified || res.Model != tc.wantModel || res.Backend != auth.BackendEnterprise {
					t.Fatalf("Enterprise TestModel(%q) = %+v", tc.input, res)
				}
				if !strings.Contains(res.Detail, "Gemini Enterprise") {
					t.Fatalf("Enterprise TestModel(%q) detail = %q, want Gemini Enterprise wording", tc.input, res.Detail)
				}
				if gotAPIKey != "" {
					t.Fatalf("expected no x-goog-api-key header in Enterprise mode, got %q", gotAPIKey)
				}
				if gotPath != tc.wantPath {
					t.Fatalf("Enterprise request path = %q, want exact %q", gotPath, tc.wantPath)
				}
			})
		}
	})

	t.Run("custom model ID preserved verbatim with zero fallback", func(t *testing.T) {
		const customID = "tunedModels/custom-alpha-2026.1"
		var gotPath string

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"name":"tunedModels/custom-alpha-2026.1"}`))
		}))
		defer srv.Close()

		p := gemini.NewProvider(
			gemini.WithBaseURL(srv.URL+"/"),
			gemini.WithHTTPClient(srv.Client()),
		)
		snap := auth.NewSnapshot(map[string]string{
			auth.EnvGeminiAPIKey: "test-secret-value",
		}, p)

		res, err := p.TestModel(context.Background(), snap, customID)
		if err != nil {
			t.Fatalf("TestModel(custom) failed: %v", err)
		}
		if !res.Verified || res.Model != customID {
			t.Fatalf("res = %+v, want Verified=true Model=%q", res, customID)
		}
		if !strings.HasSuffix(gotPath, "/"+customID) {
			t.Fatalf("request path = %q, want suffix /%s", gotPath, customID)
		}

		// Also confirm WithTestModelFunc receives the exact verbatim model ID.
		var seenModel string
		p2 := gemini.NewProvider(
			gemini.WithHTTPClient(offlineHTTPClient(t)),
			gemini.WithTestModelFunc(func(_ context.Context, _ *genai.Client, model string) error {
				seenModel = model
				return nil
			}),
		)
		res2, err := p2.TestModel(context.Background(), snap, "  "+customID+"  ")
		if err != nil {
			t.Fatalf("TestModel(WithTestModelFunc) failed: %v", err)
		}
		if seenModel != customID || res2.Model != customID || !res2.Verified {
			t.Fatalf("seenModel=%q res2=%+v, want %q", seenModel, res2, customID)
		}
	})

	t.Run("HTTP 404 wraps ErrModelNotFound naming model without leaking secrets", func(t *testing.T) {
		const secret = "test-secret-value"
		const missingModel = "gemini-does-not-exist-99"

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"code":404,"status":"NOT_FOUND","message":"secret body with test-secret-value and ?key=another-secret"}}`))
		}))
		defer srv.Close()

		p := gemini.NewProvider(
			gemini.WithBaseURL(srv.URL+"/"),
			gemini.WithHTTPClient(srv.Client()),
		)
		snap := auth.NewSnapshot(map[string]string{
			auth.EnvGeminiAPIKey: secret,
		}, p)

		res, err := p.TestModel(context.Background(), snap, missingModel)
		if !errors.Is(err, gemini.ErrModelNotFound) {
			t.Fatalf("TestModel(404) err = %v, want ErrModelNotFound", err)
		}
		if res.Verified {
			t.Fatalf("res.Verified = true on 404, want false")
		}
		msg := err.Error()
		if !strings.Contains(msg, missingModel) {
			t.Fatalf("error %q does not mention model ID %q", msg, missingModel)
		}
		for _, leaked := range []string{secret, "another-secret", "secret body", "?key="} {
			if strings.Contains(msg, leaked) {
				t.Fatalf("404 error leaked %q: %s", leaked, msg)
			}
		}
	})

	t.Run("NOT_FOUND status without HTTP code wraps ErrModelNotFound", func(t *testing.T) {
		const missingModel = "publishers/google/models/unknown-model"
		p := gemini.NewProvider(
			gemini.WithHTTPClient(offlineHTTPClient(t)),
			gemini.WithTestModelFunc(func(context.Context, *genai.Client, string) error {
				return genai.APIError{Status: "NOT_FOUND", Message: "leaked-upstream-detail"}
			}),
		)
		snap := auth.NewSnapshot(map[string]string{
			auth.EnvGeminiAPIKey: "test-api-key-not-found",
		}, p)

		_, err := p.TestModel(context.Background(), snap, missingModel)
		if !errors.Is(err, gemini.ErrModelNotFound) {
			t.Fatalf("TestModel(NOT_FOUND) err = %v, want ErrModelNotFound", err)
		}
		if !strings.Contains(err.Error(), missingModel) {
			t.Fatalf("error %q missing model ID %q", err.Error(), missingModel)
		}
		if strings.Contains(err.Error(), "leaked-upstream-detail") {
			t.Fatalf("error leaked upstream message: %s", err.Error())
		}
	})

	t.Run("HTTP 401 403 429 mapped cleanly without leaking API key", func(t *testing.T) {
		const secret = "test-secret-value"
		cases := []struct {
			name       string
			code       int
			status     string
			wantTarget error
			wantSubstr string
		}{
			{name: "401", code: http.StatusUnauthorized, status: "UNAUTHENTICATED", wantSubstr: "401"},
			{name: "403", code: http.StatusForbidden, status: "PERMISSION_DENIED", wantSubstr: "403"},
			{name: "429", code: http.StatusTooManyRequests, status: "RESOURCE_EXHAUSTED", wantTarget: gemini.ErrRateLimited, wantSubstr: "429"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.code)
					_, _ = w.Write([]byte(`{"error":{"code":` + tc.name + `,"status":"` + tc.status + `","message":"raw secret test-secret-value ?key=extra-secret"}}`))
				}))
				defer srv.Close()

				p := gemini.NewProvider(
					gemini.WithBaseURL(srv.URL+"/"),
					gemini.WithHTTPClient(srv.Client()),
				)
				snap := auth.NewSnapshot(map[string]string{
					auth.EnvGeminiAPIKey: secret,
				}, p)

				res, err := p.TestModel(context.Background(), snap, "fake-model-alpha")
				if err == nil {
					t.Fatalf("TestModel(%s) = nil, want error", tc.name)
				}
				if res.Verified {
					t.Fatalf("res.Verified = true on %s, want false", tc.name)
				}
				if tc.wantTarget != nil && !errors.Is(err, tc.wantTarget) {
					t.Fatalf("TestModel(%s) err = %v, want errors.Is(..., %v)", tc.name, err, tc.wantTarget)
				}
				msg := err.Error()
				if !strings.Contains(msg, tc.wantSubstr) {
					t.Fatalf("error %q missing %q", msg, tc.wantSubstr)
				}
				for _, leaked := range []string{secret, "extra-secret", "raw secret", "?key="} {
					if strings.Contains(msg, leaked) {
						t.Fatalf("error leaked %q: %s", leaked, msg)
					}
				}
			})
		}
	})

	t.Run("invalid model ID and unconfigured auth fail fast without HTTP call", func(t *testing.T) {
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
		configuredSnap := auth.NewSnapshot(map[string]string{
			auth.EnvGeminiAPIKey: "test-secret-value",
		}, p)

		for _, badID := range []string{"", "   ", "bad model", "models/../x", "m?key=1"} {
			if _, err := p.TestModel(context.Background(), configuredSnap, badID); err == nil {
				t.Errorf("TestModel(%q) = nil, want error", badID)
			}
		}

		unconfiguredSnap := auth.NewSnapshot(nil, p)
		if _, err := p.TestModel(context.Background(), unconfiguredSnap, "fake-model-alpha"); err == nil {
			t.Error("TestModel(unconfigured) = nil, want error")
		}

		if called {
			t.Fatal("expected zero HTTP calls for invalid model ID or unconfigured auth")
		}
	})
}

type fakeNetNonTimeoutErr struct{}

func (fakeNetNonTimeoutErr) Error() string   { return "dial failed with dummy-net-secret" }
func (fakeNetNonTimeoutErr) Timeout() bool   { return false }
func (fakeNetNonTimeoutErr) Temporary() bool { return false }

func TestClassifyErrorAndTestModelEdges(t *testing.T) {
	isolateTestEnv(t)

	if got := gemini.ClassifyError("op", auth.BackendAPIKey, nil); got != nil {
		t.Fatalf("ClassifyError(nil) = %v, want nil", got)
	}
	if got := gemini.ClassifyError("", auth.BackendEnterprise, errors.New("boom dummy-ent-secret")); got == nil ||
		!strings.Contains(got.Error(), "Gemini Enterprise request") || strings.Contains(got.Error(), "dummy-ent-secret") {
		t.Fatalf("ClassifyError(empty op enterprise) = %v", got)
	}
	if got := gemini.ClassifyError("op", auth.BackendAPIKey, gemini.ErrRateLimited); !errors.Is(got, gemini.ErrRateLimited) {
		t.Fatalf("ClassifyError(ErrRateLimited) = %v, want ErrRateLimited", got)
	}

	// All 7 gRPC status-only (Code=0) cases + pointer *genai.APIError + 5xx/4xx boundaries.
	statusCases := []struct {
		name         string
		backend      auth.Backend
		err          error
		wantTarget   error
		wantSubstr   string
		forbidSubstr string
	}{
		{"grpc DEADLINE_EXCEEDED", auth.BackendAPIKey, genai.APIError{Status: "DEADLINE_EXCEEDED"}, context.DeadlineExceeded, "timed out", ""},
		{"grpc UNAUTHENTICATED", auth.BackendEnterprise, &genai.APIError{Status: "UNAUTHENTICATED"}, nil, "401", ""},
		{"grpc PERMISSION_DENIED", auth.BackendAPIKey, genai.APIError{Status: "PERMISSION_DENIED"}, nil, "403", ""},
		{"grpc NOT_FOUND", auth.BackendAPIKey, &genai.APIError{Status: "NOT_FOUND"}, nil, "404", ""},
		{"grpc INVALID_ARGUMENT", auth.BackendAPIKey, genai.APIError{Status: "INVALID_ARGUMENT"}, nil, "400", ""},
		{"grpc INTERNAL", auth.BackendAPIKey, genai.APIError{Status: "INTERNAL"}, nil, "500", ""},
		{"grpc UNAVAILABLE", auth.BackendAPIKey, genai.APIError{Status: "UNAVAILABLE"}, nil, "503", ""},
		{"http 599 upstream boundary", auth.BackendAPIKey, &genai.APIError{Code: 599}, nil, "upstream service error", ""},
		{"http 418 non-5xx boundary", auth.BackendAPIKey, genai.APIError{Code: http.StatusTeapot}, nil, "HTTP 418", "upstream service error"},
		{"http 600 above-5xx boundary", auth.BackendAPIKey, genai.APIError{Code: 600}, nil, "HTTP 600", "upstream service error"},
		{"http 999 unknown status text", auth.BackendAPIKey, genai.APIError{Code: 999}, nil, "HTTP error", "upstream service error"},
		{"net.Error timeout", auth.BackendAPIKey, fakeTimeoutErr{}, context.DeadlineExceeded, "timed out", ""},
		{"net.Error non-timeout", auth.BackendAPIKey, fakeNetNonTimeoutErr{}, nil, "network transport error", ""},
		{"plain text resource_exhausted", auth.BackendAPIKey, errors.New("RESOURCE_EXHAUSTED for key"), gemini.ErrRateLimited, "rate limit", ""},
		{"plain text rate limit", auth.BackendAPIKey, errors.New("hit rate limit"), gemini.ErrRateLimited, "rate limit", ""},
		{"plain text too many requests", auth.BackendAPIKey, errors.New("Too Many Requests"), gemini.ErrRateLimited, "rate limit", ""},
	}
	for _, tc := range statusCases {
		t.Run(tc.name, func(t *testing.T) {
			got := gemini.ClassifyError("call", tc.backend, tc.err)
			if got == nil {
				t.Fatal("expected non-nil error")
			}
			if tc.wantTarget != nil && !errors.Is(got, tc.wantTarget) {
				t.Fatalf("got %v, want target %v", got, tc.wantTarget)
			}
			if !strings.Contains(got.Error(), tc.wantSubstr) {
				t.Fatalf("error %q missing %q", got.Error(), tc.wantSubstr)
			}
			if tc.forbidSubstr != "" && strings.Contains(got.Error(), tc.forbidSubstr) {
				t.Fatalf("error %q unexpectedly contained %q", got.Error(), tc.forbidSubstr)
			}
			if strings.Contains(got.Error(), "dummy-net-secret") {
				t.Fatalf("error leaked secret: %q", got.Error())
			}
		})
	}

	// Nil provider rejected.
	var nilProv *gemini.Provider
	if _, err := nilProv.TestModel(context.Background(), auth.Snapshot{}, "fake-model-alpha"); err == nil {
		t.Fatal("nil Provider.TestModel = nil, want error")
	}

	// Direct ErrModelNotFound from testModelFn + Enterprise TestModel success across model forms and 404 wording.
	entSnap := auth.NewSnapshot(map[string]string{
		auth.EnvUseEnterprise: "true",
		auth.EnvCloudProject:  "demo-proj",
		auth.EnvCloudLocation: "global",
	}, nil)
	for _, modelID := range []string{
		"fake-model-alpha",
		"fake-model-beta",
		"fake-model-gamma",
		"models/fake-model-beta",
		"publishers/google/models/fake-model-gamma",
	} {
		var seenModel string
		var seenBackend genai.Backend
		okProv := gemini.NewProvider(
			gemini.WithHTTPClient(offlineHTTPClient(t)),
			gemini.WithTestModelFunc(func(_ context.Context, client *genai.Client, gotModel string) error {
				seenModel = gotModel
				if client != nil {
					seenBackend = client.ClientConfig().Backend
				}
				return nil
			}),
		)
		res, err := okProv.TestModel(context.Background(), entSnap, modelID)
		if err != nil || !res.Verified || res.Model != modelID || seenModel != modelID || seenBackend != genai.BackendVertexAI || !strings.Contains(res.Detail, "Gemini Enterprise") {
			t.Fatalf("Enterprise TestModel(%q) = (%+v, %v), seen=%q backend=%v", modelID, res, err, seenModel, seenBackend)
		}
	}

	nfProv := gemini.NewProvider(
		gemini.WithHTTPClient(offlineHTTPClient(t)),
		gemini.WithTestModelFunc(func(context.Context, *genai.Client, string) error { return gemini.ErrModelNotFound }),
	)
	_, err := nfProv.TestModel(context.Background(), entSnap, "custom-missing")
	if !errors.Is(err, gemini.ErrModelNotFound) || !strings.Contains(err.Error(), "Gemini Enterprise model") {
		t.Fatalf("Enterprise TestModel ErrModelNotFound = %v", err)
	}
}
