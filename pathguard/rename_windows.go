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

//go:build windows

package pathguard

import (
	"errors"
	"syscall"
	"time"
)

const (
	// windowsErrSharingViolation is Win32 ERROR_SHARING_VIOLATION (32).
	windowsErrSharingViolation syscall.Errno = 32
	windowsRenameMaxAttempts                 = 16
	windowsRenameMaxBackoff                  = 25 * time.Millisecond
)

// renameAtomic retries transient NTFS MoveFileExW contention errors
// (ERROR_ACCESS_DENIED / ERROR_SHARING_VIOLATION) caused by concurrent atomic
// replacements or brief antivirus scans, while failing fast when the target is
// an existing directory.
func renameAtomic(rename func() error, isTargetDir func() bool) error {
	var err error
	for attempt := range windowsRenameMaxAttempts {
		err = rename()
		if err == nil {
			return nil
		}
		if !isTransientWindowsRenameErr(err) || (isTargetDir != nil && isTargetDir()) {
			return err
		}
		if attempt == windowsRenameMaxAttempts-1 {
			break
		}
		backoff := min(time.Duration(attempt+1)*2*time.Millisecond, windowsRenameMaxBackoff)
		time.Sleep(backoff)
	}
	return err
}

func isTransientWindowsRenameErr(err error) bool {
	return errors.Is(err, syscall.ERROR_ACCESS_DENIED) ||
		errors.Is(err, windowsErrSharingViolation)
}
