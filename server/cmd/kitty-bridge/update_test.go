package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNewerVersion(t *testing.T) {
	for _, test := range []struct {
		current, latest string
		want            bool
	}{
		{current: "0.19.0", latest: "v0.20.0", want: true},
		{current: "v0.19.0", latest: "0.19.1", want: true},
		{current: "0.19.0", latest: "v0.19.0", want: false},
		{current: "0.20.0", latest: "v0.19.9", want: false},
		{current: "development", latest: "v0.20.0", want: false},
	} {
		if got := newerVersion(test.current, test.latest); got != test.want {
			t.Fatalf("newerVersion(%q, %q) = %v, want %v", test.current, test.latest, got, test.want)
		}
	}
}

func TestChecksumForAsset(t *testing.T) {
	const checksum = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	contents := strings.Join([]string{
		checksum + "  kitty-bridge_linux_amd64",
		checksum + " *kitty-bridge_darwin_arm64",
	}, "\n")
	if got, err := checksumForAsset(contents, "kitty-bridge_darwin_arm64"); err != nil || got != checksum {
		t.Fatalf("checksumForAsset() = %q, %v", got, err)
	}
	if _, err := checksumForAsset(contents, "kitty-bridge_linux_arm64"); err == nil {
		t.Fatal("checksumForAsset accepted a missing asset")
	}
}

func TestConfirmUpdate(t *testing.T) {
	candidate := updateCandidate{tag: "v0.20.0"}
	for _, test := range []struct {
		input string
		want  bool
	}{
		{input: "\n", want: true},
		{input: "y\n", want: true},
		{input: "n\n", want: false},
	} {
		got, err := confirmUpdate(strings.NewReader(test.input), &strings.Builder{}, candidate, false)
		if err != nil || got != test.want {
			t.Fatalf("confirmUpdate(%q) = %v, %v, want %v", test.input, got, err, test.want)
		}
	}
}

func TestDownloadUpdateFileIgnoresShortCheckClientTimeout(t *testing.T) {
	if updateDownloadClient.Timeout != 0 {
		t.Fatalf("updateDownloadClient.Timeout = %v, want 0 (no whole-download deadline)", updateDownloadClient.Timeout)
	}

	payload := "slow-binary-payload"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		time.Sleep(60 * time.Millisecond)
		_, _ = w.Write([]byte(payload))
	}))
	defer srv.Close()

	origCheckClient := updateHTTPClient
	origDownloadClient := updateDownloadClient
	t.Cleanup(func() {
		updateHTTPClient = origCheckClient
		updateDownloadClient = origDownloadClient
	})
	updateHTTPClient = &http.Client{Timeout: 10 * time.Millisecond}
	updateDownloadClient = srv.Client()

	outPath := filepath.Join(t.TempDir(), "kitty-bridge")
	if err := downloadUpdateFile(context.Background(), srv.URL, outPath); err != nil {
		t.Fatalf("downloadUpdateFile() error = %v", err)
	}
	got, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatalf("read downloaded file: %v", err)
	}
	if string(got) != payload {
		t.Fatalf("downloaded content = %q, want %q", got, payload)
	}
}

func TestApplyUpdateReplacesBinaryAndRestartsService(t *testing.T) {
	newBinary := []byte("#!/bin/sh\necho updated\n")
	sum := sha256.Sum256(newBinary)
	checksums := hex.EncodeToString(sum[:]) + "  kitty-bridge_test\n"

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/bin":
			_, _ = w.Write(newBinary)
		case "/checksums.txt":
			_, _ = w.Write([]byte(checksums))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	target, config := ghosttyUpgradeHome(t, true)
	if err := os.WriteFile(target, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}

	origDownloadClient := updateDownloadClient
	origTargetFn := updateTargetFn
	origRestartFn := restartUpdatedService
	t.Cleanup(func() {
		updateDownloadClient = origDownloadClient
		updateTargetFn = origTargetFn
		restartUpdatedService = origRestartFn
	})

	updateDownloadClient = srv.Client()
	updateTargetFn = func() (string, error) { return target, nil }

	restarted := false
	restartUpdatedService = func() error {
		got, err := os.ReadFile(target)
		if err != nil {
			t.Fatalf("read replaced binary before restart: %v", err)
		}
		if string(got) != string(newBinary) {
			t.Fatalf("restart called before binary was replaced: got %q", got)
		}
		if data, err := os.ReadFile(config); err != nil || !strings.Contains(string(data), target) {
			t.Errorf("missing Ghostty upgrade before restart: %q, %v", data, err)
		}
		restarted = true
		return nil
	}

	candidate := updateCandidate{
		tag:          "v0.21.0",
		assetName:    "kitty-bridge_test",
		assetURL:     srv.URL + "/bin",
		checksumsURL: srv.URL + "/checksums.txt",
	}
	invalid := candidate
	invalid.assetName = "missing-checksum"
	if err := applyUpdate(t.Context(), invalid, "auto", io.Discard, false); err == nil {
		t.Fatal("accepted an unverified update")
	}
	if _, err := os.Stat(config); !os.IsNotExist(err) || restarted {
		t.Fatal("failed update must not modify Ghostty or restart the service")
	}
	if err := applyUpdate(t.Context(), candidate, "auto", io.Discard, false); err != nil {
		t.Fatalf("applyUpdate() error = %v", err)
	}
	if !restarted {
		t.Fatal("applyUpdate() did not call restartUpdatedService")
	}

	restartErr := errors.New("systemctl failed")
	restartUpdatedService = func() error { return restartErr }
	err := applyUpdate(t.Context(), candidate, "auto", io.Discard, false)
	if !errors.Is(err, restartErr) {
		t.Fatalf("applyUpdate() restart error = %v, want %v", err, restartErr)
	}
}
