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

package auth

import (
	"bytes"
	"fmt"
	"slices"
	"strings"
)

const defaultEnvHeader = "# Plugin authentication configuration.\n# Managed keys are updated atomically by setup and settings tools.\n"

func isValidEnvKey(key string) bool {
	if key == "" || strings.IndexByte(key, 0) >= 0 {
		return false
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		isLetter := (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_'
		isDigit := c >= '0' && c <= '9'
		if i == 0 && !isLetter {
			return false
		}
		if !isLetter && !isDigit {
			return false
		}
	}
	return true
}

func extractEnvKey(line string) (key string, rawVal string, ok bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" || strings.HasPrefix(trimmed, "#") {
		return "", "", false
	}
	if strings.HasPrefix(trimmed, "export ") || strings.HasPrefix(trimmed, "export\t") {
		trimmed = strings.TrimSpace(trimmed[len("export"):])
	}
	eq := strings.IndexByte(trimmed, '=')
	if eq <= 0 {
		return "", "", false
	}
	k := strings.TrimSpace(trimmed[:eq])
	if !isValidEnvKey(k) {
		return "", "", false
	}
	return k, trimmed[eq+1:], true
}

func parseEnvValue(raw string) string {
	v := strings.TrimSpace(raw)
	if len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
		return unescapeDoubleQuoted(v[1 : len(v)-1])
	}
	if len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'' {
		return v[1 : len(v)-1]
	}
	return v
}

func unescapeDoubleQuoted(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			switch s[i] {
			case '"', '\\':
				b.WriteByte(s[i])
			case 'n':
				b.WriteByte('\n')
			case 'r':
				b.WriteByte('\r')
			case 't':
				b.WriteByte('\t')
			default:
				b.WriteByte('\\')
				b.WriteByte(s[i])
			}
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func formatEnvValue(v string) (string, error) {
	if strings.IndexByte(v, 0) >= 0 {
		return "", fmt.Errorf("environment value must not contain NUL bytes")
	}
	if strings.ContainsAny(v, "\r\n") {
		return "", fmt.Errorf("environment value must not contain newlines")
	}
	needsQuotes := v == "" || strings.ContainsAny(v, " \t#\"'\\$=")
	if !needsQuotes {
		return v, nil
	}
	var b strings.Builder
	b.Grow(len(v) + 2)
	b.WriteByte('"')
	for i := 0; i < len(v); i++ {
		switch v[i] {
		case '\\', '"':
			b.WriteByte('\\')
			b.WriteByte(v[i])
		default:
			b.WriteByte(v[i])
		}
	}
	b.WriteByte('"')
	return b.String(), nil
}

// parseEnvFile parses a dotenv file and returns only keys present in allowed.
// Unmanaged keys are ignored without ever inspecting process environment variables.
// Files containing NUL bytes in keys, values, or raw content fail fast.
func parseEnvFile(data []byte, allowed map[string]struct{}) (map[string]string, error) {
	values := make(map[string]string, len(allowed))
	text := strings.TrimPrefix(string(data), "\xef\xbb\xbf")
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if strings.IndexByte(line, 0) >= 0 {
			trimmed := strings.TrimSpace(line)
			if eq := strings.IndexByte(trimmed, '='); eq >= 0 {
				if strings.IndexByte(trimmed[:eq], 0) >= 0 {
					return nil, fmt.Errorf("environment key must not contain NUL bytes")
				}
				return nil, fmt.Errorf("environment value must not contain NUL bytes")
			}
			return nil, fmt.Errorf("environment file must not contain NUL bytes")
		}
		key, rawVal, ok := extractEnvKey(line)
		if !ok {
			continue
		}
		if _, managed := allowed[key]; !managed {
			continue
		}
		val := parseEnvValue(rawVal)
		if val == "" {
			delete(values, key)
			continue
		}
		values[key] = val
	}
	return values, nil
}

// updateEnvFile merges managed key updates and removals into existing dotenv bytes
// while preserving comments, blank lines, and all unmanaged lines verbatim.
func updateEnvFile(existing []byte, updates map[string]string, removals map[string]struct{}) ([]byte, error) {
	if bytes.IndexByte(existing, 0) >= 0 {
		return nil, fmt.Errorf("existing environment file must not contain NUL bytes")
	}
	for k := range removals {
		if !isValidEnvKey(k) {
			return nil, fmt.Errorf("invalid environment key %q", k)
		}
	}
	formatted := make(map[string]string, len(updates))
	for k, v := range updates {
		if !isValidEnvKey(k) {
			return nil, fmt.Errorf("invalid environment key %q", k)
		}
		fv, err := formatEnvValue(v)
		if err != nil {
			return nil, fmt.Errorf("key %q: %w", k, err)
		}
		formatted[k] = fv
	}

	var outLines []string
	written := make(map[string]struct{}, len(updates))

	if len(existing) > 0 {
		text := strings.TrimPrefix(string(existing), "\xef\xbb\xbf")
		lines := strings.Split(text, "\n")
		// Drop trailing empty element created by final newline so we do not add blank lines.
		if len(lines) > 0 && lines[len(lines)-1] == "" {
			lines = lines[:len(lines)-1]
		}
		for _, line := range lines {
			clean := strings.TrimSuffix(line, "\r")
			key, _, ok := extractEnvKey(clean)
			if !ok {
				outLines = append(outLines, clean)
				continue
			}
			if _, removed := removals[key]; removed {
				continue
			}
			if fv, updated := formatted[key]; updated {
				if _, already := written[key]; already {
					continue
				}
				outLines = append(outLines, key+"="+fv)
				written[key] = struct{}{}
				continue
			}
			outLines = append(outLines, clean)
		}
	}

	remaining := make([]string, 0, len(formatted))
	for k := range formatted {
		if _, already := written[k]; !already {
			remaining = append(remaining, k)
		}
	}
	slices.Sort(remaining)
	for _, k := range remaining {
		outLines = append(outLines, k+"="+formatted[k])
	}

	var buf bytes.Buffer
	for _, line := range outLines {
		buf.WriteString(line)
		buf.WriteByte('\n')
	}
	return buf.Bytes(), nil
}
