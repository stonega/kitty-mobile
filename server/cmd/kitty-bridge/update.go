package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/service"
)

const updateRepository = "stonega/kitty-mobile"

var (
	updateHTTPClient = &http.Client{Timeout: 5 * time.Second}
	// Release binary downloads can legitimately take longer than a quick version check.
	// Limit connection/header stalls without imposing a short total transfer deadline.
	updateDownloadClient = &http.Client{
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
			ExpectContinueTimeout: 1 * time.Second,
		},
	}
	updateTargetFn        = updateTarget
	restartUpdatedService = func() error { return service.RestartIfRunning(service.Config{}) }
)

type githubRelease struct {
	TagName string `json:"tag_name"`
}

type updateCandidate struct {
	tag          string
	assetName    string
	assetURL     string
	checksumsURL string
}

func newerVersion(current, latest string) bool {
	currentParts, ok := versionParts(current)
	if !ok {
		return false
	}
	latestParts, ok := versionParts(latest)
	if !ok {
		return false
	}
	for i := range currentParts {
		if latestParts[i] != currentParts[i] {
			return latestParts[i] > currentParts[i]
		}
	}
	return false
}

func versionParts(value string) ([3]int, bool) {
	var parts [3]int
	value = strings.TrimPrefix(strings.TrimSpace(value), "v")
	value = strings.SplitN(value, "-", 2)[0]
	fields := strings.Split(value, ".")
	if len(fields) != len(parts) {
		return parts, false
	}
	for i, field := range fields {
		n, err := strconv.Atoi(field)
		if err != nil || n < 0 {
			return parts, false
		}
		parts[i] = n
	}
	return parts, true
}

func latestRelease(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://api.github.com/repos/"+updateRepository+"/releases/latest", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "kitty-bridge-update-check")
	resp, err := updateHTTPClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("latest release returned %s", resp.Status)
	}
	var release githubRelease
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&release); err != nil {
		return "", err
	}
	if _, ok := versionParts(release.TagName); !ok {
		return "", errors.New("latest release has an invalid version")
	}
	return release.TagName, nil
}

func candidateForUpdate(tag string) (updateCandidate, error) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		return updateCandidate{}, errors.New("automatic updates are unsupported on this operating system")
	}
	tag = strings.TrimSpace(tag)
	if tag == "" {
		return updateCandidate{}, errors.New("latest release has no tag")
	}
	assetName := fmt.Sprintf("kitty-bridge_%s_%s", runtime.GOOS, runtime.GOARCH)
	encodedTag := url.PathEscape(tag)
	base := "https://github.com/" + updateRepository + "/releases/download/" + encodedTag
	return updateCandidate{
		tag:          tag,
		assetName:    assetName,
		assetURL:     base + "/" + assetName,
		checksumsURL: base + "/checksums.txt",
	}, nil
}

func checkForUpdate(ctx context.Context, current string) (updateCandidate, bool, error) {
	tag, err := latestRelease(ctx)
	if err != nil {
		return updateCandidate{}, false, err
	}
	if !newerVersion(current, tag) {
		return updateCandidate{}, false, nil
	}
	candidate, err := candidateForUpdate(tag)
	if err != nil {
		return updateCandidate{}, false, err
	}
	return candidate, true, nil
}

func confirmUpdate(in io.Reader, out io.Writer, candidate updateCandidate, zh bool) (bool, error) {
	if zh {
		fmt.Fprintf(out, "发现 kitty-bridge 新版本 %s。现在更新吗？[Y/n] ", candidate.tag)
	} else {
		fmt.Fprintf(out, "A newer kitty-bridge version %s is available. Update now? [Y/n] ", candidate.tag)
	}
	line, err := bufio.NewReader(in).ReadString('\n')
	if errors.Is(err, io.EOF) && strings.TrimSpace(line) == "" {
		return false, nil
	}
	if err != nil && !errors.Is(err, io.EOF) {
		return false, err
	}
	answer := strings.ToLower(strings.TrimSpace(line))
	return answer == "" || answer == "y" || answer == "yes", nil
}

func maybeUpdate(ctx context.Context, current, mode string, in io.Reader, out io.Writer, zh bool) (bool, error) {
	if _, err := updateTargetFn(); err != nil {
		return false, nil
	}
	candidate, available, err := checkForUpdate(ctx, current)
	if err != nil || !available {
		return false, nil
	}
	confirmed, err := confirmUpdate(in, out, candidate, zh)
	if err != nil || !confirmed {
		return false, err
	}
	if zh {
		fmt.Fprintln(out, "正在下载并验证更新...")
	} else {
		fmt.Fprintln(out, "Downloading and verifying the update...")
	}
	if err := applyUpdate(ctx, candidate, mode, out, zh); err != nil {
		return false, err
	}
	if zh {
		fmt.Fprintln(out, "更新完成。请重新运行 kitty-bridge。")
	} else {
		fmt.Fprintln(out, "Update complete. Run kitty-bridge again.")
	}
	return true, nil
}

func applyUpdate(ctx context.Context, candidate updateCandidate, mode string, out io.Writer, zh bool) error {
	executable, err := updateTargetFn()
	if err != nil {
		return err
	}

	dir, err := os.MkdirTemp("", "kitty-bridge-update-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	assetPath := filepath.Join(dir, candidate.assetName)
	if err := downloadUpdateFile(ctx, candidate.assetURL, assetPath); err != nil {
		return err
	}
	checksums, err := downloadUpdateBytes(ctx, candidate.checksumsURL)
	if err != nil {
		return err
	}
	expected, err := checksumForAsset(string(checksums), candidate.assetName)
	if err != nil {
		return err
	}
	actual, err := checksumFile(assetPath)
	if err != nil {
		return err
	}
	if actual != expected {
		return fmt.Errorf("update checksum mismatch: expected %s, got %s", expected, actual)
	}
	if err := installCopy(assetPath, executable); err != nil {
		return fmt.Errorf("replace current executable: %w", err)
	}
	checkGhosttyUpgrade(executable, candidate.tag, mode, true, out, zh)
	if err := restartUpdatedService(); err != nil {
		return fmt.Errorf("installed %q but could not restart the user service: %w", executable, err)
	}
	return nil
}

func updateTarget() (string, error) {
	executable, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("resolve current executable: %w", err)
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		return "", fmt.Errorf("resolve current executable: %w", err)
	}
	if filepath.Base(executable) != "kitty-bridge" {
		return "", errors.New("automatic update requires an installed kitty-bridge executable")
	}
	if err := checkInstallTarget(executable, executable); err != nil {
		return "", err
	}
	return executable, nil
}

func downloadUpdateFile(ctx context.Context, address, path string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/octet-stream")
	req.Header.Set("User-Agent", "kitty-bridge-update")
	resp, err := updateDownloadClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download returned %s", resp.Status)
	}
	out, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, resp.Body)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func downloadUpdateBytes(ctx context.Context, address string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "text/plain")
	req.Header.Set("User-Agent", "kitty-bridge-update")
	resp, err := updateDownloadClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("checksum download returned %s", resp.Status)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 1<<20))
}

func checksumForAsset(contents, asset string) (string, error) {
	for _, line := range strings.Split(contents, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && strings.TrimPrefix(fields[1], "*") == asset {
			checksum := strings.ToLower(fields[0])
			if len(checksum) == sha256.Size*2 {
				if _, err := hex.DecodeString(checksum); err == nil {
					return checksum, nil
				}
			}
		}
	}
	return "", fmt.Errorf("missing SHA256 checksum for %s", asset)
}

func checksumFile(path string) (string, error) {
	in, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer in.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, in); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}
