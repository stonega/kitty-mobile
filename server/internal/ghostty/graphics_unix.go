//go:build darwin || linux

package ghostty

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// readGraphicsFileSafe safely reads a Kitty graphics t=f or t=t file without
// ever deleting it or blocking on FIFOs/devices. Only regular files owned by
// the current UID or located inside a system temp directory are permitted, and
// total read bytes are strictly capped at maxGraphicsFileBytes.
func readGraphicsFileSafe(rawPath string, offset, size int) ([]byte, error) {
	if rawPath == "" || strings.ContainsRune(rawPath, 0) {
		return nil, errors.New("invalid graphics file path")
	}
	cleanPath := filepath.Clean(rawPath)
	if !filepath.IsAbs(cleanPath) {
		return nil, errors.New("graphics file path must be absolute")
	}
	resolved, err := filepath.EvalSymlinks(cleanPath)
	if err != nil {
		return nil, fmt.Errorf("resolve graphics file: %w", err)
	}
	resolved = filepath.Clean(resolved)

	// Open with O_NONBLOCK and O_NOFOLLOW so a FIFO/device never stalls the
	// PTY stream and a symlink swapped in after EvalSymlinks is rejected.
	fd, err := unix.Open(resolved, unix.O_RDONLY|unix.O_NONBLOCK|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, fmt.Errorf("open graphics file: %w", err)
	}
	f := os.NewFile(uintptr(fd), resolved)
	defer f.Close()

	fi, err := f.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat graphics file: %w", err)
	}
	if !fi.Mode().IsRegular() {
		return nil, errors.New("graphics file is not a regular file")
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return nil, errors.New("cannot verify graphics file ownership")
	}
	if int(st.Uid) != os.Getuid() && !isPathInTempDir(resolved) {
		return nil, errors.New("graphics file ownership/location not permitted")
	}

	fileSize := fi.Size()
	if fileSize < 0 {
		return nil, errors.New("invalid graphics file size")
	}
	if offset < 0 || size < 0 {
		return nil, errors.New("invalid graphics file offset/size")
	}
	if int64(offset) > fileSize {
		return nil, errors.New("graphics file offset past EOF")
	}
	if offset > 0 {
		if _, err := f.Seek(int64(offset), io.SeekStart); err != nil {
			return nil, fmt.Errorf("seek graphics file: %w", err)
		}
	}

	if int64(size) > int64(maxGraphicsFileBytes) {
		return nil, errors.New("graphics file requested size exceeds max size")
	}
	maxRead := int64(maxGraphicsFileBytes)
	if size > 0 && int64(size) < maxRead {
		maxRead = int64(size)
	}
	if size == 0 && fileSize-int64(offset) > int64(maxGraphicsFileBytes) {
		return nil, errors.New("graphics file exceeds max size")
	}

	data, err := io.ReadAll(io.LimitReader(f, maxRead+1))
	if err != nil {
		return nil, fmt.Errorf("read graphics file: %w", err)
	}
	if int64(len(data)) > int64(maxGraphicsFileBytes) {
		return nil, errors.New("graphics file exceeds max size")
	}
	if size > 0 && len(data) > size {
		data = data[:size]
	}
	return data, nil
}

func isPathInTempDir(resolved string) bool {
	candidates := []string{"/tmp", "/private/tmp", os.TempDir()}
	if evalTmp, err := filepath.EvalSymlinks(os.TempDir()); err == nil && evalTmp != "" {
		candidates = append(candidates, evalTmp)
	}
	for _, dir := range candidates {
		if dir == "" {
			continue
		}
		cleanDir := filepath.Clean(dir)
		if resolved == cleanDir || strings.HasPrefix(resolved, cleanDir+string(filepath.Separator)) {
			return true
		}
	}
	return false
}
