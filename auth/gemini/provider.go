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

// Package gemini provides a Google GenAI auth.Provider backed by google.golang.org/genai
// that constructs clients directly from auth.Snapshot without relying on process-global
// environment variables.
package gemini

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/danicat/mcp-app-kit/auth"
	"google.golang.org/genai"
)

// ErrRateLimited reports that a Gemini API or Vertex AI request was throttled
// due to rate limits or exhausted quota (HTTP 429 / RESOURCE_EXHAUSTED).
var ErrRateLimited = errors.New("gemini API rate limited")

// Option customizes a Provider.
type Option func(*Provider)

// WithHTTPClient injects a custom HTTP client for GenAI requests and tests.
func WithHTTPClient(client *http.Client) Option {
	return func(p *Provider) {
		p.httpClient = client
	}
}

// WithBaseURL overrides the GenAI API base URL (useful for proxies and offline tests).
func WithBaseURL(baseURL string) Option {
	return func(p *Provider) {
		p.baseURL = strings.TrimSpace(baseURL)
	}
}

// WithAPIVersion overrides the GenAI API version header/path segment.
func WithAPIVersion(version string) Option {
	return func(p *Provider) {
		p.apiVersion = strings.TrimSpace(version)
	}
}

// WithProbeFunc overrides the default lightweight verification request executed by Probe.
func WithProbeFunc(fn func(context.Context, *genai.Client) error) Option {
	return func(p *Provider) {
		p.probeFn = fn
	}
}

// Provider implements auth.Provider for Gemini Enterprise (Vertex AI ADC) and Gemini API keys.
type Provider struct {
	httpClient *http.Client
	baseURL    string
	apiVersion string
	probeFn    func(context.Context, *genai.Client) error
}

// NewProvider returns a Gemini authentication provider configured with opts.
func NewProvider(opts ...Option) *Provider {
	p := &Provider{}
	for _, opt := range opts {
		if opt != nil {
			opt(p)
		}
	}
	return p
}

// Classify inspects snap using the standard Gemini .env rules.
func (p *Provider) Classify(snap auth.Snapshot) auth.Status {
	return auth.ClassifyGemini(snap)
}

// NewClient builds a *genai.Client directly from snap without reading or mutating
// process-global environment variables, ensuring probe and live-call parity.
func (p *Provider) NewClient(ctx context.Context, snap auth.Snapshot) (*genai.Client, error) {
	status := p.Classify(snap)
	if !status.Configured {
		return nil, errors.New(status.Detail)
	}

	var cfg genai.ClientConfig
	switch status.Backend {
	case auth.BackendEnterprise:
		cfg = genai.ClientConfig{
			Backend:  genai.BackendVertexAI,
			Project:  status.Project,
			Location: status.Location,
		}
	case auth.BackendAPIKey:
		apiKey := strings.TrimSpace(snap.Get(status.Source))
		if apiKey == "" {
			apiKey = strings.TrimSpace(snap.Get(auth.EnvGeminiAPIKey))
		}
		if apiKey == "" {
			apiKey = strings.TrimSpace(snap.Get(auth.EnvGoogleAPIKey))
		}
		if apiKey == "" {
			return nil, errors.New("Gemini API key is not set")
		}
		cfg = genai.ClientConfig{
			Backend: genai.BackendGeminiAPI,
			APIKey:  apiKey,
		}
	default:
		return nil, fmt.Errorf("unsupported Gemini authentication backend %q", status.Backend)
	}

	if p.httpClient != nil {
		cfg.HTTPClient = p.httpClient
	}
	if p.baseURL != "" {
		cfg.HTTPOptions.BaseURL = p.baseURL
	}
	if p.apiVersion != "" {
		cfg.HTTPOptions.APIVersion = p.apiVersion
	}

	client, err := genai.NewClient(ctx, &cfg)
	if err != nil {
		return nil, ClassifyError(clientInitOp(status.Backend), status.Backend, err)
	}
	return client, nil
}

// Probe builds a client from snap via NewClient and performs a lightweight model
// listing check to confirm live credentials work. Returned errors report clean status
// categories without echoing raw upstream error bodies, query strings, or secrets.
func (p *Provider) Probe(ctx context.Context, snap auth.Snapshot) error {
	status := p.Classify(snap)
	client, err := p.NewClient(ctx, snap)
	if err != nil {
		return err
	}

	if p.probeFn != nil {
		err = p.probeFn(ctx, client)
	} else {
		_, err = client.Models.List(ctx, &genai.ListModelsConfig{PageSize: 1})
	}
	if err != nil {
		return ClassifyError(probeOp(status.Backend), status.Backend, err)
	}
	return nil
}

// ClassifyError maps a Google GenAI SDK, HTTP, or transport error into a secret-free
// category error without echoing raw upstream bodies, headers, or URL query strings.
// Rate limits and quota exhaustion wrap ErrRateLimited, and context cancellation or
// timeouts preserve context.Canceled / context.DeadlineExceeded for errors.Is checks.
func ClassifyError(op string, backend auth.Backend, err error) error {
	if err == nil {
		return nil
	}
	op = strings.TrimSpace(op)
	if op == "" {
		if backend == auth.BackendEnterprise {
			op = "Gemini Enterprise request"
		} else {
			op = "Gemini request"
		}
	}

	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%s timed out: %w", op, context.DeadlineExceeded)
	}
	if errors.Is(err, context.Canceled) {
		return fmt.Errorf("%s canceled: %w", op, context.Canceled)
	}
	if errors.Is(err, ErrRateLimited) {
		return fmt.Errorf("%s failed: %w", op, ErrRateLimited)
	}

	if code, status, ok := apiErrorInfo(err); ok {
		if code == http.StatusTooManyRequests || strings.EqualFold(status, "RESOURCE_EXHAUSTED") {
			if code > 0 {
				label := httpStatusLabel(code)
				return fmt.Errorf("%s failed (HTTP %d %s): quota or rate limit exceeded: %w", op, code, label, ErrRateLimited)
			}
			return fmt.Errorf("%s failed (RESOURCE_EXHAUSTED): quota or rate limit exceeded: %w", op, ErrRateLimited)
		}
		if code > 0 {
			return formatHTTPStatusError(op, backend, code)
		}
		switch strings.ToUpper(status) {
		case "DEADLINE_EXCEEDED":
			return fmt.Errorf("%s timed out: %w", op, context.DeadlineExceeded)
		case "UNAUTHENTICATED":
			return formatHTTPStatusError(op, backend, http.StatusUnauthorized)
		case "PERMISSION_DENIED":
			return formatHTTPStatusError(op, backend, http.StatusForbidden)
		case "NOT_FOUND":
			return formatHTTPStatusError(op, backend, http.StatusNotFound)
		case "INVALID_ARGUMENT":
			return formatHTTPStatusError(op, backend, http.StatusBadRequest)
		case "INTERNAL":
			return formatHTTPStatusError(op, backend, http.StatusInternalServerError)
		case "UNAVAILABLE":
			return formatHTTPStatusError(op, backend, http.StatusServiceUnavailable)
		}
	}

	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		if urlErr.Timeout() {
			return fmt.Errorf("%s timed out: %w", op, context.DeadlineExceeded)
		}
		return fmt.Errorf("%s failed: network request error", op)
	}

	var netErr net.Error
	if errors.As(err, &netErr) {
		if netErr.Timeout() {
			return fmt.Errorf("%s timed out: %w", op, context.DeadlineExceeded)
		}
		return fmt.Errorf("%s failed: network transport error", op)
	}

	if isRateLimitText(err.Error()) {
		return fmt.Errorf("%s failed: quota or rate limit exceeded: %w", op, ErrRateLimited)
	}

	if backend == auth.BackendEnterprise {
		return fmt.Errorf("%s failed: request rejected or Google Cloud credentials unavailable", op)
	}
	return fmt.Errorf("%s failed: request rejected or credentials invalid", op)
}

func clientInitOp(backend auth.Backend) string {
	if backend == auth.BackendEnterprise {
		return "create Gemini Enterprise client"
	}
	return "create Gemini client"
}

func probeOp(backend auth.Backend) string {
	if backend == auth.BackendEnterprise {
		return "Gemini Enterprise verification"
	}
	return "Gemini verification"
}

func apiErrorInfo(err error) (code int, status string, ok bool) {
	var apiErr genai.APIError
	if errors.As(err, &apiErr) && (apiErr.Code > 0 || strings.TrimSpace(apiErr.Status) != "") {
		return apiErr.Code, strings.TrimSpace(apiErr.Status), true
	}
	var apiErrPtr *genai.APIError
	if errors.As(err, &apiErrPtr) && apiErrPtr != nil && (apiErrPtr.Code > 0 || strings.TrimSpace(apiErrPtr.Status) != "") {
		return apiErrPtr.Code, strings.TrimSpace(apiErrPtr.Status), true
	}
	return 0, "", false
}

func isRateLimitText(msg string) bool {
	lower := strings.ToLower(msg)
	return strings.Contains(lower, "resource_exhausted") ||
		strings.Contains(lower, "rate limit") ||
		strings.Contains(lower, "too many requests")
}

func httpStatusLabel(code int) string {
	label := http.StatusText(code)
	if label == "" {
		return "HTTP error"
	}
	return label
}

func formatHTTPStatusError(op string, backend auth.Backend, code int) error {
	label := httpStatusLabel(code)
	switch code {
	case http.StatusBadRequest:
		return fmt.Errorf("%s failed (HTTP %d %s): invalid authentication configuration or request", op, code, label)
	case http.StatusUnauthorized:
		if backend == auth.BackendEnterprise {
			return fmt.Errorf("%s failed (HTTP %d %s): Google Cloud credentials were rejected", op, code, label)
		}
		return fmt.Errorf("%s failed (HTTP %d %s): API key was rejected", op, code, label)
	case http.StatusForbidden:
		if backend == auth.BackendEnterprise {
			return fmt.Errorf("%s failed (HTTP %d %s): access denied for the configured project or credentials", op, code, label)
		}
		return fmt.Errorf("%s failed (HTTP %d %s): API key does not have access", op, code, label)
	case http.StatusNotFound:
		return fmt.Errorf("%s failed (HTTP %d %s): configured endpoint, project, or location was not found", op, code, label)
	case http.StatusTooManyRequests:
		return fmt.Errorf("%s failed (HTTP %d %s): quota or rate limit exceeded: %w", op, code, label, ErrRateLimited)
	default:
		if code >= 500 && code <= 599 {
			return fmt.Errorf("%s failed (HTTP %d %s): upstream service error", op, code, label)
		}
		return fmt.Errorf("%s failed (HTTP %d %s)", op, code, label)
	}
}
