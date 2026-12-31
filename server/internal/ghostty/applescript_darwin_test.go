//go:build darwin

package ghostty

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestGhosttyV13AppleScriptsCompileWithOSACompile(t *testing.T) {
	if _, err := os.Stat("/Applications/Ghostty.app"); err != nil {
		t.Skip("/Applications/Ghostty.app not installed; skipping real osacompile check")
	}
	osacompilePath, err := exec.LookPath("osacompile")
	if err != nil {
		t.Skip("osacompile not available")
	}

	tmpDir := t.TempDir()
	scripts := allGhosttyV13Scripts()
	if len(scripts) == 0 {
		t.Fatal("expected non-empty V13 AppleScript map")
	}
	for name, script := range scripts {
		t.Run(name, func(t *testing.T) {
			for _, forbidden := range []string{"name override", "tty of ", "pid of "} {
				if strings.Contains(script, forbidden) {
					t.Fatalf("V13 script %s must not reference 1.4-only property %q", name, forbidden)
				}
			}
			outPath := filepath.Join(tmpDir, name+".scpt")
			cmd := exec.Command(osacompilePath, "-o", outPath, "-e", script)
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("osacompile failed for %s: %v\noutput: %s", name, err, string(out))
			}
		})
	}

	// If installed Ghostty.app supports 1.4.0+ properties (name override in sdef),
	// compile-check all V14 AppleScript constants too.
	sdefBytes, sdefErr := os.ReadFile("/Applications/Ghostty.app/Contents/Resources/Ghostty.sdef")
	if sdefErr == nil && strings.Contains(string(sdefBytes), `name="name override"`) {
		for name, script := range allGhosttyV14Scripts() {
			t.Run(name, func(t *testing.T) {
				outPath := filepath.Join(tmpDir, name+".scpt")
				cmd := exec.Command(osacompilePath, "-o", outPath, "-e", script)
				out, err := cmd.CombinedOutput()
				if err != nil {
					t.Fatalf("osacompile failed for %s on Ghostty 1.4+: %v\noutput: %s", name, err, string(out))
				}
			})
		}
	}
}

func TestIsAppleScriptCompileError(t *testing.T) {
	for _, msg := range []string{
		"123:127: syntax error: A identifier can’t go after this property. (-2740)",
		"compilation error: A identifier can't go after this property. (-2740)",
		"syntax error: Expected end of line, etc. but found identifier. (-2741)",
	} {
		if !isAppleScriptCompileError(errors.New(msg)) {
			t.Fatalf("expected compile error detection for %q", msg)
		}
	}
	for _, msg := range []string{
		"Ghostty is not running",
		"execution error: Ghostty got an error: Application isn’t running. (-600)",
		"Not authorized to send Apple events to Ghostty",
		"terminal not found",
	} {
		if isAppleScriptCompileError(errors.New(msg)) {
			t.Fatalf("unexpected compile error detection for runtime error %q", msg)
		}
	}
}

func TestAppleScriptV14FallbackToV13AndCaching(t *testing.T) {
	var (
		mu       sync.Mutex
		scripts  []string
		v14Calls int
		v13Calls int
	)

	b := NewBackend()
	b.disableAppleScript = false
	b.run = func(_ context.Context, name string, args ...string) ([]byte, error) {
		if name != "osascript" || len(args) < 2 {
			return nil, errors.New("unexpected command")
		}
		script := args[1]
		mu.Lock()
		scripts = append(scripts, script)
		isV14 := strings.Contains(script, "name override") || strings.Contains(script, "tty of term")
		if isV14 {
			v14Calls++
		} else {
			v13Calls++
		}
		mu.Unlock()

		if isV14 {
			return nil, errors.New("compilation error: A identifier can’t go after this property. (-2740)")
		}
		if script == ghosttyListScriptV13 {
			row := strings.Join([]string{
				"win-1", "Ghostty", "1",
				"tab-1", "Main", "1", "1",
				"term-1", "zsh", "1", "/tmp", "", "0",
			}, asFieldSep)
			return []byte(row + "\n"), nil
		}
		if script == ghosttyLaunchScriptV13 {
			return []byte("term-new" + asFieldSep + "\n"), nil
		}
		return []byte("ok\n"), nil
	}

	ctx := t.Context()

	// First call: setTitleAS tries V14 -> hits -2740 -> caches V13 -> retries V13 and succeeds!
	if err := b.setTitleAS(ctx, "term-1", "Hello 1.3.1"); err != nil {
		t.Fatalf("setTitleAS fallback failed: %v", err)
	}
	if b.getASDialect() != asDialectV13 {
		t.Fatalf("expected asDialectV13 cached, got %d", b.getASDialect())
	}

	// Subsequent calls must go straight to V13 with ZERO additional V14 invocations.
	rows, err := b.listGhosttyAppleScript(ctx)
	if err != nil || len(rows) != 1 || rows[0].TermID != "term-1" {
		t.Fatalf("listGhosttyAppleScript V13 = %+v, %v", rows, err)
	}
	termID, tty, err := b.launchNative(ctx, "tab", "term-1", "down", "/tmp", "NewTab", "direct:/usr/local/bin/kitty-bridge wrap", "lid-1")
	if err != nil || termID != "term-new" || tty != "" {
		t.Fatalf("launchNative V13 = (%q, %q, %v)", termID, tty, err)
	}

	mu.Lock()
	defer mu.Unlock()
	if v14Calls != 1 {
		t.Fatalf("expected exactly 1 V14 probe call before caching V13, got %d", v14Calls)
	}
	if v13Calls != 3 {
		t.Fatalf("expected 3 V13 calls (setTitle + list + launch), got %d", v13Calls)
	}
}
