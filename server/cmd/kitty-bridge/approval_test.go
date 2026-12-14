//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
	"github.com/stonega/kitty-mobile/server/internal/preview"
)

func testPrompt() approvalPrompt {
	return approvalPrompt{Path: "/tmp/Example Project/我的报告.md", Deadline: time.Now().Add(2 * time.Minute).UnixMilli()}
}

func TestApprovalRequiresExplicitChoice(t *testing.T) {
	for _, tc := range []struct {
		name    string
		keys    []rune
		approve bool
	}{
		{"enter", []rune{tea.KeyEnter}, false},
		{"escape", []rune{tea.KeyRight, tea.KeyEsc}, false},
		{"left", []rune{tea.KeyRight, tea.KeyLeft, tea.KeyEnter}, false},
		{"language resets choice", []rune{tea.KeyRight, 'l', tea.KeyEnter}, false},
		{"allow", []rune{tea.KeyRight, tea.KeyEnter}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := &approvalModel{approvalPrompt: testPrompt(), width: 78, height: 18, now: time.Now()}
			body := ansi.Strip(m.View().Content)
			for _, s := range []string{m.Path, "This file only", "One hour", "All devices", "› Deny", "120s left"} {
				if !strings.Contains(body, s) {
					t.Fatalf("missing %s in %s", s, body)
				}
			}
			var cmd tea.Cmd
			for _, k := range tc.keys {
				_, cmd = m.Update(tea.KeyPressMsg{Code: k})
			}
			if cmd == nil || m.approved != tc.approve {
				t.Fatalf("incorrect decision, approved=%v", m.approved)
			}
		})
	}
}

func TestApprovalShowsCompleteRequest(t *testing.T) {
	p := testPrompt()
	p.Directory, p.Persistent, p.Chinese = true, true, true
	p.Path = "/tmp/" + strings.Repeat("long dir 文件/", 22) + "尾部"
	m := &approvalModel{approvalPrompt: p, width: 78, height: p.initialHeight(), now: time.Now()}
	body := ansi.Strip(m.View().Content)
	for _, s := range []string{"目录及所有子目录", "长期有效", "尾部", "› 拒绝", "令牌"} {
		if !strings.Contains(body, s) {
			t.Errorf("missing %s in %s", s, body)
		}
	}
	m.Update(tea.KeyPressMsg{Code: tea.KeyRight})
	if !m.selected {
		t.Fatal("full size prompt should be usable")
	}
	m.Update(tea.WindowSizeMsg{Width: 78, Height: 16})
	if !strings.Contains(m.View().Content, "放大") || m.selected {
		t.Fatal("selection survived clipped path")
	}
	m.Update(tea.KeyPressMsg{Code: tea.KeyRight})
	m.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	if m.approved {
		t.Fatal("approved a partially visible request")
	}
	m.Update(tea.WindowSizeMsg{Width: 78, Height: p.initialHeight()})
	m.Update(tea.KeyPressMsg{Code: tea.KeyRight})
	m.Deadline = time.Now().Add(-time.Second).UnixMilli()
	m.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	if m.approved {
		t.Fatal("approved an expired request")
	}
	if _, cmd := m.Update(pulse(time.Now())); cmd == nil {
		t.Fatal("countdown did not stop")
	}
}

func TestApprovalLaunchIsolation(t *testing.T) {
	t.Setenv("KITTY_LISTEN_ON", "unix:/tmp/kitty-main")
	t.Setenv("KITTY_BRIDGE_TOKEN", "private-pairing-token")
	t.Setenv("KITTY_WINDOW_ID", "100")
	p := testPrompt()
	cmd := approvalCommand(t.Context(), "/bin/kitty", "/path/kitty-bridge", "/tmp/dir/reply", p)
	args := strings.Join(cmd.Args, " ")
	for _, flag := range []string{"--config NONE", "--single-instance=no", "--session none", "allow_remote_control=no", "listen_on=none", "clear_all_shortcuts=yes", "--preview-confirm /tmp/dir/reply"} {
		if !strings.Contains(args, flag) {
			t.Fatal("missing isolation flag", flag)
		}
	}
	if strings.Contains(args, p.Path) || strings.Contains(args, "private-pairing-token") {
		t.Fatal("request in argv")
	}
	for _, v := range cmd.Env {
		if strings.HasPrefix(v, "KITTY_") {
			t.Fatal("inherited parent Kitty environment")
		}
	}
}

// Run this test in a direct child of a stub Kitty. It cannot read or modify
// the real desktop and only handles the synthetic prompt below.
func TestApprovalPeer(t *testing.T) {
	path := os.Getenv("KM_TEST_SOCKET")
	if path == "" {
		return
	}
	conn, err := net.DialTimeout("unix", path, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(3 * time.Second))
	var prompt approvalPrompt
	if err := json.NewDecoder(conn).Decode(&prompt); err != nil {
		t.Fatal(err)
	}
	if prompt.Path != testPrompt().Path {
		t.Fatal("wrong request")
	}
	if _, err := conn.Write([]byte(os.Getenv("KM_TEST_ANSWER"))); err != nil {
		t.Fatal(err)
	}
}

func TestApprovalChannel(t *testing.T) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("KM_TEST_EXEC", self)
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	for _, tc := range []struct {
		name, answer string
		allow        bool
	}{
		{"allow", "Y", true}, {"deny", "N", false}, {"closed", "", false}, {"unexpected", "X", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("KM_TEST_ANSWER", tc.answer)
			bin := filepath.Join(t.TempDir(), "stub")
			const script = `#!/bin/sh
for addr do :; done
export KM_TEST_SOCKET="$addr"
"$KM_TEST_EXEC" -test.run '^TestApprovalPeer$'
exit $?
`
			if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			ok, err := askInKitty(ctx, bin, self, testPrompt())
			if err != nil || ok != tc.allow || ctx.Err() != nil {
				t.Fatalf("result=%v err=%v ctx=%v", ok, err, ctx.Err())
			}
		})
	}
}

func TestApprovalRejectsUnrelatedConnection(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "km-peer-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(dir)
	socket := filepath.Join(dir, "reply")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	conn, err := net.DialTimeout("unix", socket, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	peer, err := l.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	if approvalChild(peer, os.Getpid()) {
		t.Fatal("accepted a peer that was not a child")
	}
}

func TestApprovalFallbackOnlyOnLaunchFailure(t *testing.T) {
	for _, tc := range []struct {
		bin      string
		fallback bool
	}{
		{"/missing/kitty", true}, {"/usr/bin/false", true}, {"/usr/bin/true", false},
	} {
		ok, err := askInKitty(t.Context(), tc.bin, "", testPrompt())
		if ok || errors.Is(err, errNoKitty) != tc.fallback {
			t.Fatal(tc, ok, err)
		}
	}
}

func TestNativeFallbackAfterKittyLaunchFailure(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("uses a local Zenity stub")
	}
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	t.Setenv("HOME", bin)
	t.Setenv("DISPLAY", ":test")
	t.Setenv("KM_FALLBACK", filepath.Join(bin, "shown"))
	script := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\n"+body+"\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	script("zenity", `echo shown >> "$KM_FALLBACK"
exit 1`)
	p := testPrompt()
	req := preview.Request{Grant: preview.Grant{Scope: preview.Scope{Path: p.Path, Kind: "file"}}, Deadline: p.Deadline}
	script("kitty", "exit 1")
	if ok, err := confirmPreview(t.Context(), req); err != nil || ok {
		t.Fatal(ok, err)
	}
	script("kitty", "exit 0")
	if ok, err := confirmPreview(t.Context(), req); err != nil || ok {
		t.Fatal(ok, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if ok, err := confirmPreview(ctx, req); ok || !errors.Is(err, context.Canceled) {
		t.Fatal(ok, err)
	}
	data, err := os.ReadFile(os.Getenv("KM_FALLBACK"))
	if err != nil || string(data) != "shown\n" {
		t.Fatalf("expected exactly one fallback, got %q: %v", data, err)
	}
}
