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

package pathguard

import (
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"strings"
)

// DefaultDenyPatterns returns the default credential and OS system path patterns
// blocked by a Guard. The "/var" entry excludes macOS per-user temporary
// directories under "/var/folders" and "/private/var/folders".
func DefaultDenyPatterns() []string {
	return []string{
		".ssh",
		".gnupg",
		".aws",
		".kube",
		".docker",
		".azure",
		".gcp",
		".config/gcloud",
		"AppData/Roaming/gcloud",
		".git-credentials",
		".netrc",
		".npmrc",
		"Library/Keychains",
		"/etc",
		"/usr",
		"/bin",
		"/sbin",
		"/var",
		"/Library",
		"/System",
		"/proc",
		"/sys",
		"C:/Windows",
	}
}

type denyKind int

const (
	denyRelativeSegments denyKind = iota
	denyPOSIXAbs
	denyDriveAbs
)

type denyRule struct {
	raw        string
	kind       denyKind
	prefix     string   // normalized lowercase prefix for absolute rules
	exceptions []string // normalized lowercase prefix exceptions for absolute rules
	segments   []string // normalized lowercase segments for relative rules
}

func compileDenyPatterns(patterns []string) ([]denyRule, error) {
	rules := make([]denyRule, 0, len(patterns))
	for _, raw := range patterns {
		compiled, err := compileDenyPattern(raw)
		if err != nil {
			return nil, err
		}
		rules = append(rules, compiled...)
	}
	return rules, nil
}

func compileDenyPattern(raw string) ([]denyRule, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, errors.New("pathguard: deny pattern must not be empty")
	}
	if strings.ContainsRune(raw, 0) {
		return nil, fmt.Errorf("pathguard: deny pattern %q contains null byte", raw)
	}

	norm := strings.ReplaceAll(raw, "\\", "/")

	// Windows drive-rooted absolute pattern, e.g. "C:/Windows" or "C:\Windows".
	if hasDrivePrefix(norm) {
		drive := strings.ToLower(norm[:2])
		rest := norm[2:]
		if rest == "" {
			return nil, fmt.Errorf("pathguard: deny pattern %q must include a path after drive letter", raw)
		}
		if !strings.HasPrefix(rest, "/") {
			return nil, fmt.Errorf("pathguard: deny pattern %q has relative drive path", raw)
		}
		cleanedRest := path.Clean(rest)
		if cleanedRest == "/" {
			return nil, fmt.Errorf("pathguard: deny pattern %q must not deny an entire drive root", raw)
		}
		return []denyRule{{
			raw:    raw,
			kind:   denyDriveAbs,
			prefix: drive + strings.ToLower(cleanedRest),
		}}, nil
	}

	// POSIX absolute pattern, e.g. "/etc" or "/System".
	if strings.HasPrefix(norm, "/") {
		cleaned := path.Clean(norm)
		if cleaned == "/" {
			return nil, fmt.Errorf("pathguard: deny pattern %q must not deny filesystem root", raw)
		}
		lowerPrefix := strings.ToLower(cleaned)
		var exceptions []string
		if lowerPrefix == "/var" {
			exceptions = []string{"/var/folders", "/private/var/folders"}
		}
		out := []denyRule{{
			raw:        raw,
			kind:       denyPOSIXAbs,
			prefix:     lowerPrefix,
			exceptions: exceptions,
		}}
		// On platforms where OS paths are symlinks (e.g. /etc -> /private/etc on macOS),
		// also register the resolved canonical prefix so both forms are blocked.
		if resolved, err := filepath.EvalSymlinks(filepath.FromSlash(cleaned)); err == nil {
			resNorm := path.Clean(strings.ReplaceAll(resolved, "\\", "/"))
			resLower := strings.ToLower(resNorm)
			if resNorm != "/" && strings.HasPrefix(resNorm, "/") && resLower != out[0].prefix {
				out = append(out, denyRule{
					raw:        raw,
					kind:       denyPOSIXAbs,
					prefix:     resLower,
					exceptions: exceptions,
				})
			}
		}
		return out, nil
	}

	// Relative single-segment or multi-segment pattern, e.g. ".ssh" or "Library/Keychains".
	cleaned := path.Clean(norm)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return nil, fmt.Errorf("pathguard: deny pattern %q must not be relative traversal", raw)
	}
	parts := strings.Split(strings.ToLower(cleaned), "/")
	for _, seg := range parts {
		if seg == "" || seg == "." || seg == ".." {
			return nil, fmt.Errorf("pathguard: deny pattern %q contains invalid segment", raw)
		}
	}
	return []denyRule{{
		raw:      raw,
		kind:     denyRelativeSegments,
		segments: parts,
	}}, nil
}

func (g *Guard) checkDenied(candidate string) error {
	if candidate == "" {
		return nil
	}
	norm := strings.ReplaceAll(candidate, "\\", "/")
	lower := strings.ToLower(norm)

	var (
		isDrive   bool
		isPOSIX   bool
		cleanFull string
		segments  []string
	)

	switch {
	case hasDrivePrefix(lower):
		isDrive = true
		drive := lower[:2]
		rest := lower[2:]
		if !strings.HasPrefix(rest, "/") {
			rest = "/" + rest
		}
		cleanedRest := path.Clean(rest)
		cleanFull = drive + cleanedRest
		trimmed := strings.TrimPrefix(cleanedRest, "/")
		if trimmed != "" {
			segments = strings.Split(trimmed, "/")
		}
	case strings.HasPrefix(lower, "/"):
		isPOSIX = true
		cleanFull = path.Clean(lower)
		trimmed := strings.TrimPrefix(cleanFull, "/")
		if trimmed != "" {
			segments = strings.Split(trimmed, "/")
		}
	default:
		cleanFull = path.Clean(lower)
		if cleanFull != "." && cleanFull != "" {
			segments = strings.Split(cleanFull, "/")
		}
	}

	for _, rule := range g.denyRules {
		switch rule.kind {
		case denyDriveAbs:
			if isDrive && matchesPrefixBoundary(cleanFull, rule.prefix) {
				return fmt.Errorf("pathguard: path %q matches denied pattern %q", candidate, rule.raw)
			}
		case denyPOSIXAbs:
			if isPOSIX && matchesPrefixBoundary(cleanFull, rule.prefix) && !matchesAnyPrefixBoundary(cleanFull, rule.exceptions) {
				return fmt.Errorf("pathguard: path %q matches denied pattern %q", candidate, rule.raw)
			}
		case denyRelativeSegments:
			if containsSegmentSequence(segments, rule.segments) {
				return fmt.Errorf("pathguard: path %q matches denied pattern %q", candidate, rule.raw)
			}
		}
	}
	return nil
}

func matchesPrefixBoundary(p, prefix string) bool {
	return p == prefix || strings.HasPrefix(p, prefix+"/")
}

func matchesAnyPrefixBoundary(p string, prefixes []string) bool {
	for _, prefix := range prefixes {
		if matchesPrefixBoundary(p, prefix) {
			return true
		}
	}
	return false
}

func containsSegmentSequence(haystack, needle []string) bool {
	if len(needle) == 0 || len(haystack) < len(needle) {
		return false
	}
	limit := len(haystack) - len(needle)
	for i := 0; i <= limit; i++ {
		matched := true
		for j := range needle {
			if haystack[i+j] != needle[j] {
				matched = false
				break
			}
		}
		if matched {
			return true
		}
	}
	return false
}

func hasDrivePrefix(s string) bool {
	if len(s) < 2 || s[1] != ':' {
		return false
	}
	c := s[0]
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}
