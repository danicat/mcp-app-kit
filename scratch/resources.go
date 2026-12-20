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

package scratch

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/url"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// URI builds the canonical MCP resource URI (<appScheme>://scratch/<sessionID>/<name>)
// for a scratch file after validating sessionID and name.
func (s *Store) URI(sessionID, name string) (string, error) {
	if s == nil {
		return "", errors.New("scratch: store is nil")
	}
	if err := s.ValidateSessionID(sessionID); err != nil {
		return "", err
	}
	slashName, err := s.validateFileName(name)
	if err != nil {
		return "", err
	}

	segs := strings.Split(slashName, "/")
	for i, seg := range segs {
		segs[i] = url.PathEscape(seg)
	}
	return fmt.Sprintf("%s://%s/%s/%s", s.appScheme, scratchHostLabel, sessionID, strings.Join(segs, "/")), nil
}

// ParseURI parses and validates a canonical scratch resource URI belonging to
// this store, returning its sessionID and slash-normalized relative file name.
func (s *Store) ParseURI(raw string) (sessionID, name string, err error) {
	if s == nil {
		return "", "", errors.New("scratch: store is nil")
	}
	if strings.TrimSpace(raw) == "" {
		return "", "", errors.New("scratch: resource URI must not be empty")
	}
	if strings.ContainsRune(raw, 0) {
		return "", "", errors.New("scratch: resource URI contains null byte")
	}

	u, err := url.Parse(raw)
	if err != nil {
		return "", "", fmt.Errorf("scratch: parse resource URI %q: %w", raw, err)
	}
	if strings.ToLower(u.Scheme) != s.appScheme {
		return "", "", fmt.Errorf("%w: got %q, want %q", ErrInvalidScheme, u.Scheme, s.appScheme)
	}
	if u.Host != scratchHostLabel {
		return "", "", fmt.Errorf("scratch: invalid resource host %q, want %q", u.Host, scratchHostLabel)
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", "", fmt.Errorf("scratch: resource URI %q must not include userinfo, query, or fragment", raw)
	}

	escapedPath := u.EscapedPath()
	if !strings.HasPrefix(escapedPath, "/") {
		return "", "", fmt.Errorf("scratch: resource URI %q missing session path", raw)
	}
	trimmed := strings.TrimPrefix(escapedPath, "/")
	rawSession, rawName, ok := strings.Cut(trimmed, "/")
	if !ok || rawSession == "" || rawName == "" {
		return "", "", fmt.Errorf("scratch: resource URI %q must include session and file name", raw)
	}

	if err := s.ValidateSessionID(rawSession); err != nil {
		return "", "", err
	}

	rawSegs := strings.Split(rawName, "/")
	decodedSegs := make([]string, len(rawSegs))
	for i, seg := range rawSegs {
		if seg == "" {
			return "", "", fmt.Errorf("scratch: resource URI %q contains empty path segment", raw)
		}
		unescaped, uerr := url.PathUnescape(seg)
		if uerr != nil {
			return "", "", fmt.Errorf("scratch: decode segment %q in %q: %w", seg, raw, uerr)
		}
		if unescaped == "" || unescaped == "." || unescaped == ".." ||
			strings.ContainsAny(unescaped, "/\\\x00") {
			return "", "", fmt.Errorf("scratch: resource URI %q contains invalid path segment %q", raw, unescaped)
		}
		decodedSegs[i] = unescaped
	}

	joined := strings.Join(decodedSegs, "/")
	slashName, err := s.validateFileName(joined)
	if err != nil {
		return "", "", err
	}
	return rawSession, slashName, nil
}

// ResourceLink constructs an MCP ResourceLink pointing to meta.
func (s *Store) ResourceLink(meta FileMeta, title string) *mcp.ResourceLink {
	size := meta.Size
	return &mcp.ResourceLink{
		URI:      meta.URI,
		Name:     meta.Name,
		Title:    title,
		MIMEType: meta.MIMEType,
		Size:     &size,
	}
}

// RegisterResourceTemplate registers the store's URI template
// (<appScheme>://scratch/{session}/{name}) on srv so MCP clients can fetch
// scratch files via resources/read. Textual MIME types are served as Text and
// binary MIME types as raw Blob bytes.
func (s *Store) RegisterResourceTemplate(srv *mcp.Server, name, description string) error {
	if s == nil {
		return errors.New("scratch: store is nil")
	}
	if srv == nil {
		return errors.New("scratch: mcp server must not be nil")
	}

	tmplName := strings.TrimSpace(name)
	if tmplName == "" {
		tmplName = s.appScheme + "-scratch"
	}

	uriTemplate := fmt.Sprintf("%s://%s/{session}/{name}", s.appScheme, scratchHostLabel)
	srv.AddResourceTemplate(&mcp.ResourceTemplate{
		URITemplate: uriTemplate,
		Name:        tmplName,
		Description: description,
	}, func(_ context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
		if req == nil || req.Params == nil {
			return nil, errors.New("scratch: missing read resource params")
		}
		sessionID, fileName, err := s.ParseURI(req.Params.URI)
		if err != nil {
			return nil, err
		}
		data, meta, err := s.ReadFile(sessionID, fileName)
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, mcp.ResourceNotFoundError(req.Params.URI)
			}
			return nil, err
		}

		contents := &mcp.ResourceContents{
			URI:      meta.URI,
			MIMEType: meta.MIMEType,
		}
		if isTextMIMEType(meta.MIMEType) {
			contents.Text = string(data)
		} else {
			if data == nil {
				data = []byte{}
			}
			contents.Blob = data
		}
		return &mcp.ReadResourceResult{
			Contents: []*mcp.ResourceContents{contents},
		}, nil
	})
	return nil
}

func isTextMIMEType(mimeType string) bool {
	if mimeType == "" {
		return false
	}
	mediaType, params, err := mime.ParseMediaType(mimeType)
	if err != nil {
		mediaType = strings.ToLower(strings.TrimSpace(mimeType))
	}
	if strings.HasPrefix(mediaType, "text/") {
		return true
	}
	switch mediaType {
	case "application/json",
		"application/xml",
		"application/javascript",
		"application/ecmascript",
		"application/yaml",
		"application/x-yaml",
		"application/toml",
		"image/svg+xml":
		return true
	}
	if strings.HasSuffix(mediaType, "+json") || strings.HasSuffix(mediaType, "+xml") {
		return true
	}
	if cs := strings.ToLower(strings.TrimSpace(params["charset"])); cs == "utf-8" || cs == "utf8" {
		return true
	}
	return false
}
