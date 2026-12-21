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
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const tempFileRetries = 16

// WriteFileAtomic atomically writes data to path with permissions perm.
// It ensures missing parent directories exist (mode 0o755), creates a unique
// sibling temp file, sets perm before writing any bytes, syncs and closes the
// file, and renames it into place.
func WriteFileAtomic(path string, data []byte, perm fs.FileMode) error {
	if path == "" {
		return errors.New("pathguard: target path must not be empty")
	}
	if strings.ContainsRune(path, 0) {
		return errors.New("pathguard: target path contains null byte")
	}

	dir := filepath.Dir(path)
	base := filepath.Base(path)

	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("pathguard: create parent directory for %q: %w", path, err)
	}

	f, err := os.CreateTemp(dir, "."+base+".tmp-*")
	if err != nil {
		return fmt.Errorf("pathguard: create temp file for %q: %w", path, err)
	}
	tmpPath := f.Name()

	return commitTempFile(
		f,
		data,
		perm,
		fmt.Sprintf("%q", path),
		func() error { return os.Rename(tmpPath, path) },
		func() bool {
			info, err := os.Stat(path)
			return err == nil && info.IsDir()
		},
		func() error { return os.Remove(tmpPath) },
	)
}

// WriteFileAtomicInRoot atomically writes data to a local relative path inside
// root with permissions perm, using a unique sibling temp file inside root.
func WriteFileAtomicInRoot(root *os.Root, rel string, data []byte, perm fs.FileMode) error {
	if root == nil {
		return errors.New("pathguard: root must not be nil")
	}
	if rel == "" {
		return errors.New("pathguard: relative path must not be empty")
	}
	if strings.ContainsRune(rel, 0) {
		return errors.New("pathguard: relative path contains null byte")
	}
	if !filepath.IsLocal(rel) {
		return fmt.Errorf("pathguard: path %q is not local", rel)
	}

	cleaned := filepath.Clean(rel)
	if cleaned == "." {
		return errors.New("pathguard: target path must not be root directory")
	}

	dir := filepath.Dir(cleaned)
	base := filepath.Base(cleaned)

	f, tmpRel, err := createTempInRoot(root, dir, base, perm)
	if err != nil {
		return fmt.Errorf("pathguard: create temp file for %q in root: %w", rel, err)
	}

	return commitTempFile(
		f,
		data,
		perm,
		fmt.Sprintf("%q in root", rel),
		func() error { return root.Rename(tmpRel, cleaned) },
		func() bool {
			info, err := root.Stat(cleaned)
			return err == nil && info.IsDir()
		},
		func() error { return root.Remove(tmpRel) },
	)
}

func commitTempFile(
	f *os.File,
	data []byte,
	perm fs.FileMode,
	label string,
	rename func() error,
	isTargetDir func() bool,
	remove func() error,
) error {
	closed := false
	renamed := false
	defer func() {
		if !closed {
			_ = f.Close()
		}
		if !renamed {
			_ = remove()
		}
	}()

	if err := f.Chmod(perm); err != nil {
		return fmt.Errorf("pathguard: chmod temp file for %s: %w", label, err)
	}
	if len(data) > 0 {
		n, err := f.Write(data)
		if err != nil {
			return fmt.Errorf("pathguard: write temp file for %s: %w", label, err)
		}
		if n != len(data) {
			return fmt.Errorf("pathguard: short write for %s: wrote %d of %d bytes", label, n, len(data))
		}
	}
	if err := f.Sync(); err != nil {
		return fmt.Errorf("pathguard: sync temp file for %s: %w", label, err)
	}
	closed = true
	if err := f.Close(); err != nil {
		return fmt.Errorf("pathguard: close temp file for %s: %w", label, err)
	}
	if err := renameAtomic(rename, isTargetDir); err != nil {
		return fmt.Errorf("pathguard: rename temp file to %s: %w", label, err)
	}
	renamed = true
	return nil
}

func createTempInRoot(root *os.Root, dir, base string, perm fs.FileMode) (*os.File, string, error) {
	var raw [8]byte
	for range tempFileRetries {
		if _, err := rand.Read(raw[:]); err != nil {
			return nil, "", fmt.Errorf("generate random suffix: %w", err)
		}
		name := "." + base + ".tmp-" + hex.EncodeToString(raw[:])
		tmpRel := name
		if dir != "." {
			tmpRel = filepath.Join(dir, name)
		}
		f, err := root.OpenFile(tmpRel, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
		if err == nil {
			return f, tmpRel, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return nil, "", err
		}
	}
	return nil, "", errors.New("exhausted unique temp file attempts")
}
