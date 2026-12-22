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
	"time"
	"unicode"

	"github.com/danicat/mcp-app-kit/auth"
	"google.golang.org/genai"
)

// ErrRateLimited reports that a Gemini API or Vertex AI request was throttled
// due to rate limits or exhausted quota (HTTP 429 / RESOURCE_EXHAUSTED).
var ErrRateLimited = errors.New("gemini API rate limited")

// ErrModelNotFound reports that the requested Gemini or Vertex AI model ID was
// not found or is unavailable for the configured credentials (HTTP 404 / NOT_FOUND).
var ErrModelNotFound = errors.New("gemini model not found")

// ModelTestResult summarizes the outcome of a live model accessibility check.
type ModelTestResult struct {
	Model     string       `json:"model"`
	Backend   auth.Backend `json:"backend"`
	Verified  bool         `json:"verified"`
	LatencyMS int64        `json:"latency_ms"`
	Detail    string       `json:"detail"`
}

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

// WithTestModelFunc overrides the default model lookup request executed by TestModel.
func WithTestModelFunc(fn func(context.Context, *genai.Client, string) error) Option {
	return func(p *Provider) {
		p.testModelFn = fn
	}
}

// Provider implements auth.Provider for Gemini Enterprise (Vertex AI ADC) and Gemini API keys.
type Provider struct {
	httpClient  *http.Client
	baseURL     string
	apiVersion  string
	probeFn     func(context.Context, *genai.Client) error
	testModelFn func(context.Context, *genai.Client, string) error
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

const maxModelIDLen = 256

// ValidateModelID trims surrounding whitespace from modelID and validates that
// it is a non-empty, well-formed model identifier without embedded whitespace,
// control characters, query/fragment delimiters ('?', '#'), parent traversal
// (".."), or excessive length (>256 bytes). Any valid model identifier format
// (such as "gemini-2.5-flash", "models/gemini-2.5-pro",
// "publishers/google/models/gemini-2.5-flash", or custom tuned model names) is
// preserved verbatim.
func ValidateModelID(modelID string) (string, error) {
	clean := strings.TrimSpace(modelID)
	if clean == "" {
		return "", errors.New("gemini model ID must not be empty")
	}
	if len(clean) > maxModelIDLen {
		return "", fmt.Errorf("gemini model ID is too long: got %d characters, maximum is %d", len(clean), maxModelIDLen)
	}
	if strings.Contains(clean, "..") {
		return "", fmt.Errorf("gemini model ID %q must not contain \"..\"", clean)
	}
	if strings.ContainsAny(clean, "?#") {
		return "", fmt.Errorf("gemini model ID %q must not contain '?' or '#'", clean)
	}
	for _, r := range clean {
		if unicode.IsControl(r) {
			return "", errors.New("gemini model ID must not contain control characters")
		}
		if unicode.IsSpace(r) {
			return "", fmt.Errorf("gemini model ID %q must not contain whitespace", clean)
		}
	}
	return clean, nil
}

// TestModel validates modelID, constructs a client from snap via NewClient, and
// verifies that exact modelID is accessible (with zero fallback to another
// model). HTTP 404 / NOT_FOUND responses return an actionable error wrapping
// ErrModelNotFound naming modelID without echoing raw upstream bodies or
// secrets; other errors are mapped through ClassifyError.
func (p *Provider) TestModel(ctx context.Context, snap auth.Snapshot, modelID string) (ModelTestResult, error) {
	if p == nil {
		return ModelTestResult{}, errors.New("gemini provider must not be nil")
	}

	cleanModel, err := ValidateModelID(modelID)
	if err != nil {
		return ModelTestResult{}, err
	}

	status := p.Classify(snap)
	client, err := p.NewClient(ctx, snap)
	if err != nil {
		return ModelTestResult{
			Model:   cleanModel,
			Backend: status.Backend,
			Detail:  err.Error(),
		}, err
	}

	start := time.Now()
	if p.testModelFn != nil {
		err = p.testModelFn(ctx, client, cleanModel)
	} else {
		_, err = client.Models.Get(ctx, cleanModel, nil)
	}
	elapsed := time.Since(start)

	if err != nil {
		var classified error
		if isModelNotFoundErr(err) {
			code, _, _ := apiErrorInfo(err)
			classified = formatModelNotFoundError(status.Backend, cleanModel, code)
		} else {
			classified = ClassifyError(testModelOp(status.Backend, cleanModel), status.Backend, err)
		}
		return ModelTestResult{
			Model:     cleanModel,
			Backend:   status.Backend,
			Verified:  false,
			LatencyMS: elapsed.Milliseconds(),
			Detail:    classified.Error(),
		}, classified
	}

	detail := fmt.Sprintf("Model %q is accessible via Gemini API", cleanModel)
	if status.Backend == auth.BackendEnterprise {
		detail = fmt.Sprintf("Model %q is accessible via Gemini Enterprise", cleanModel)
	}
	return ModelTestResult{
		Model:     cleanModel,
		Backend:   status.Backend,
		Verified:  true,
		LatencyMS: elapsed.Milliseconds(),
		Detail:    detail,
	}, nil
}

// TestModel constructs a Provider with opts and runs Provider.TestModel against
// snap and modelID.
func TestModel(ctx context.Context, snap auth.Snapshot, modelID string, opts ...Option) (ModelTestResult, error) {
	return NewProvider(opts...).TestModel(ctx, snap, modelID)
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

func testModelOp(backend auth.Backend, modelID string) string {
	if backend == auth.BackendEnterprise {
		return fmt.Sprintf("Gemini Enterprise model test (%s)", modelID)
	}
	return fmt.Sprintf("Gemini model test (%s)", modelID)
}

func isModelNotFoundErr(err error) bool {
	if errors.Is(err, ErrModelNotFound) {
		return true
	}
	code, status, ok := apiErrorInfo(err)
	return ok && (code == http.StatusNotFound || strings.EqualFold(status, "NOT_FOUND"))
}

func formatModelNotFoundError(backend auth.Backend, modelID string, code int) error {
	statusTag := "NOT_FOUND"
	if code == http.StatusNotFound {
		statusTag = fmt.Sprintf("HTTP %d %s", code, httpStatusLabel(code))
	}
	if backend == auth.BackendEnterprise {
		return fmt.Errorf("Gemini Enterprise model %q was not found (%s): verify the model ID, project, and location: %w", modelID, statusTag, ErrModelNotFound)
	}
	return fmt.Errorf("Gemini model %q was not found (%s): verify the model ID is available for your API key: %w", modelID, statusTag, ErrModelNotFound)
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
