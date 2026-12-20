package service

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type recordedCmd struct {
	Name string
	Args []string
}

func TestInspectAndControl(t *testing.T) {
	for _, platform := range []string{"linux", "darwin"} {
		t.Run(platform, func(t *testing.T) {
			home := t.TempDir()
			cfg := Config{HomeDir: home, OS: platform}
			var last string
			active := false
			cfg.Run = func(name string, args ...string) (string, error) {
				last = name + " " + strings.Join(args, " ")
				if !active && (strings.Contains(last, "is-active") || strings.Contains(last, LaunchdLabel) && args[0] == "print") {
					return "inactive", errors.New("absent")
				}
				return "active", nil
			}
			if Inspect(cfg) != NotInstalled || Control(cfg, "start") == nil || last != "" {
				t.Fatal("an absent service must never be started")
			}
			path := SystemdUnitPath(filepath.Join(home, ".config"))
			state := Running
			want := map[string]string{
				"start":   "systemctl --user start " + SystemdUnitName,
				"stop":    "systemctl --user stop " + SystemdUnitName,
				"restart": "systemctl --user try-restart " + SystemdUnitName,
			}
			if platform == "darwin" {
				path = LaunchdPlistPath(home)
				domain := fmt.Sprintf("gui/%d", os.Getuid())
				state = Loaded
				want = map[string]string{
					"start":   "launchctl bootstrap " + domain + " " + path,
					"stop":    "launchctl bootout " + domain + "/" + LaunchdLabel,
					"restart": "launchctl kickstart -k " + domain + "/" + LaunchdLabel,
				}
			}
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("test"), 0600); err != nil {
				t.Fatal(err)
			}
			if Inspect(cfg) != Stopped {
				t.Fatal("expected inactive service")
			}
			active = true
			if Inspect(cfg) != state {
				t.Fatal("expected active service")
			}
			for action, command := range want {
				if err := Control(cfg, action); err != nil || last != command {
					t.Fatalf("%s got %q and %v, want %q", action, last, err, command)
				}
			}
			if Control(cfg, "disable") == nil {
				t.Fatal("unexpected service action")
			}
		})
	}
}

func TestServicePreviewPolicy(t *testing.T) {
	check := Config{PreviewPolicy: "auto", PreviewRoots: []string{"/work/a & b", "/work/100%-$HOME"}, TailscalePort: 8787}
	args := check.bridgeArgs()
	unit := RenderSystemdUnit("/bin/kitty-bridge", "/config/env", args)
	plist := RenderLaunchdPlist("/bin/kitty-bridge", "/home/demo", false, args)
	for _, content := range []string{unit, plist} {
		if !strings.Contains(content, "-preview-policy=auto") || !strings.Contains(content, "-tailscale") {
			t.Fatal(content)
		}
	}
	if !strings.Contains(unit, `"-preview-root=/work/a & b" "-preview-root=/work/100%%-$$HOME"`) {
		t.Fatal(unit)
	}
	if !strings.Contains(plist, "<string>-preview-root=/work/a &amp; b</string>") || !strings.Contains(plist, "<string>-preview-root=/work/100%-$HOME</string>") {
		t.Fatal(plist)
	}
	if strings.Contains(strings.Join((Config{}).bridgeArgs(), " "), "-preview-policy") {
		t.Fatal("default should preserve env settings")
	}
}

func TestServiceUseSavedSetup(t *testing.T) {
	cfg := Config{UseSavedSetup: true}
	args := cfg.bridgeArgs()
	if strings.Join(args, " ") != "-qr=false -saved" {
		t.Fatalf("unexpected bridgeArgs for UseSavedSetup: %v", args)
	}
	unit := RenderSystemdUnit("/bin/kitty-bridge", "/config/env", args)
	if !strings.Contains(unit, "ExecStart=/bin/kitty-bridge -qr=false -saved") {
		t.Fatalf("systemd unit missing -saved:\n%s", unit)
	}
}

func TestRenderEnvFile(t *testing.T) {
	withCF := RenderEnvFile(true)
	if !strings.Contains(withCF, "\nKITTY_BRIDGE_TUNNEL=1\n") {
		t.Fatalf("expected active KITTY_BRIDGE_TUNNEL=1, got:\n%s", withCF)
	}

	withoutCF := RenderEnvFile(false)
	if strings.Contains(withoutCF, "\nKITTY_BRIDGE_TUNNEL=1\n") {
		t.Fatalf("expected KITTY_BRIDGE_TUNNEL=1 to be commented out when no cloudflared config, got:\n%s", withoutCF)
	}
	if !strings.Contains(withoutCF, "# KITTY_BRIDGE_TUNNEL=1") {
		t.Fatalf("expected commented example in env file, got:\n%s", withoutCF)
	}
}

func TestEnsureEnvFile(t *testing.T) {
	t.Run("creates env with tunnel enabled when cloudflared config exists", func(t *testing.T) {
		tmp := t.TempDir()
		cfPath := filepath.Join(tmp, ".cloudflared", "config.yml")
		if err := os.MkdirAll(filepath.Dir(cfPath), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(cfPath, []byte("tunnel: abc\n"), 0o600); err != nil {
			t.Fatal(err)
		}

		envPath := filepath.Join(tmp, ".config", "kitty-mobile", "env")
		created, autoTunnel, err := EnsureEnvFile(envPath, cfPath, false)
		if err != nil {
			t.Fatalf("EnsureEnvFile: %v", err)
		}
		if !created || !autoTunnel {
			t.Fatalf("got created=%v autoTunnel=%v, want true/true", created, autoTunnel)
		}
		data, err := os.ReadFile(envPath)
		if err != nil {
			t.Fatalf("read env: %v", err)
		}
		if !strings.Contains(string(data), "KITTY_BRIDGE_TUNNEL=1\n") {
			t.Fatalf("unexpected env content:\n%s", string(data))
		}
	})

	t.Run("preserves existing user env unless overwrite is true", func(t *testing.T) {
		tmp := t.TempDir()
		cfPath := filepath.Join(tmp, ".cloudflared", "config.yml")
		if err := os.MkdirAll(filepath.Dir(cfPath), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(cfPath, []byte("tunnel: abc\n"), 0o600); err != nil {
			t.Fatal(err)
		}

		envPath := filepath.Join(tmp, ".config", "kitty-mobile", "env")
		if err := os.MkdirAll(filepath.Dir(envPath), 0o700); err != nil {
			t.Fatal(err)
		}
		custom := "KITTY_BRIDGE_ADDR=127.0.0.1:9999\n"
		if err := os.WriteFile(envPath, []byte(custom), 0o600); err != nil {
			t.Fatal(err)
		}

		created, _, err := EnsureEnvFile(envPath, cfPath, false)
		if err != nil {
			t.Fatalf("EnsureEnvFile preserve: %v", err)
		}
		if created {
			t.Fatal("expected created=false when preserving existing env")
		}
		data, _ := os.ReadFile(envPath)
		if string(data) != custom {
			t.Fatalf("existing env was modified: got %q, want %q", string(data), custom)
		}

		// With overwrite=true it replaces the file
		created, autoTunnel, err := EnsureEnvFile(envPath, cfPath, true)
		if err != nil {
			t.Fatalf("EnsureEnvFile overwrite: %v", err)
		}
		if !created || !autoTunnel {
			t.Fatalf("overwrite: got created=%v autoTunnel=%v, want true/true", created, autoTunnel)
		}
		data, _ = os.ReadFile(envPath)
		if !strings.Contains(string(data), "KITTY_BRIDGE_TUNNEL=1\n") {
			t.Fatalf("overwritten env missing KITTY_BRIDGE_TUNNEL=1:\n%s", string(data))
		}
	})
}

func TestRenderSystemdUnit(t *testing.T) {
	unit := RenderSystemdUnit("/home/alice/.local/bin/kitty-bridge", "/home/alice/.config/kitty-mobile/env", Config{}.bridgeArgs())
	for _, want := range []string{
		"[Unit]",
		"[Service]",
		"EnvironmentFile=-/home/alice/.config/kitty-mobile/env",
		"ExecStart=/home/alice/.local/bin/kitty-bridge -qr=false",
		"Restart=on-failure",
		"[Install]",
		"WantedBy=default.target",
	} {
		if !strings.Contains(unit, want) {
			t.Fatalf("systemd unit missing %q:\n%s", want, unit)
		}
	}
}

func TestRenderSystemdUnitEscapesSpecialPaths(t *testing.T) {
	unit := RenderSystemdUnit(
		"/home/alice/Bridge $release/kitty-bridge",
		"/home/alice/Bridge $release/.config/kitty-mobile/env",
		[]string{"-preview-root=/home/alice/Work Files/100%/$HOME"},
	)
	for _, want := range []string{
		`EnvironmentFile=-"/home/alice/Bridge $$release/.config/kitty-mobile/env"`,
		`ExecStart="/home/alice/Bridge $$release/kitty-bridge" "-preview-root=/home/alice/Work Files/100%%/$$HOME"`,
	} {
		if !strings.Contains(unit, want) {
			t.Fatalf("systemd unit missing %q:\n%s", want, unit)
		}
	}
}

func TestRenderLaunchdPlist(t *testing.T) {
	plist := RenderLaunchdPlist("/Users/alice/.local/bin/kitty-bridge", "/Users/alice", true, Config{}.bridgeArgs())
	for _, want := range []string{
		"<string>com.kitty-mobile.bridge</string>",
		"<string>/Users/alice/.local/bin/kitty-bridge</string>",
		"<string>-qr=false</string>",
		"<key>KITTY_BRIDGE_TUNNEL</key>",
		"<string>1</string>",
		"<key>RunAtLoad</key>",
		"<key>KeepAlive</key>",
		"<string>/Users/alice/Library/Logs/kitty-bridge.log</string>",
		"<string>/Users/alice/Library/Logs/kitty-bridge.err.log</string>",
	} {
		if !strings.Contains(plist, want) {
			t.Fatalf("launchd plist missing %q:\n%s", want, plist)
		}
	}

	plistNoTunnel := RenderLaunchdPlist("/Users/alice/.local/bin/kitty-bridge", "/Users/alice", false, Config{}.bridgeArgs())
	if strings.Contains(plistNoTunnel, "KITTY_BRIDGE_TUNNEL") {
		t.Fatalf("launchd plist should omit KITTY_BRIDGE_TUNNEL when disabled:\n%s", plistNoTunnel)
	}
}

func TestLinuxInstallStatusUninstall(t *testing.T) {
	tmp := t.TempDir()
	cfPath := CloudflaredConfigPath(tmp)
	if err := os.MkdirAll(filepath.Dir(cfPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cfPath, []byte("tunnel: demo\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var cmds []recordedCmd
	runner := func(name string, args ...string) (string, error) {
		cmds = append(cmds, recordedCmd{Name: name, Args: append([]string(nil), args...)})
		if name == "systemctl" && len(args) >= 2 && args[1] == "status" {
			return "● kitty-bridge.service - active (running)", nil
		}
		return "", nil
	}

	cfg := Config{
		OS:             "linux",
		HomeDir:        tmp,
		ExecutablePath: "/usr/local/bin/kitty-bridge",
		Run:            runner,
	}

	out, err := Install(cfg)
	if err != nil {
		t.Fatalf("Install(linux): %v", err)
	}
	if !strings.Contains(out, "KITTY_BRIDGE_TUNNEL=1") {
		t.Fatalf("expected tunnel auto-enable message, got:\n%s", out)
	}

	unitPath := SystemdUnitPath(filepath.Join(tmp, ".config"))
	unitBytes, err := os.ReadFile(unitPath)
	if err != nil {
		t.Fatalf("read unit file: %v", err)
	}
	if !strings.Contains(string(unitBytes), "ExecStart=/usr/local/bin/kitty-bridge -qr=false") {
		t.Fatalf("unexpected unit content:\n%s", string(unitBytes))
	}

	envPath := EnvFilePath(filepath.Join(tmp, ".config"))
	envBytes, err := os.ReadFile(envPath)
	if err != nil {
		t.Fatalf("read env file: %v", err)
	}
	if !strings.Contains(string(envBytes), "KITTY_BRIDGE_TUNNEL=1") {
		t.Fatalf("unexpected env content:\n%s", string(envBytes))
	}

	if len(cmds) != 2 {
		t.Fatalf("expected 2 systemctl calls, got %d: %+v", len(cmds), cmds)
	}
	if cmds[0].Name != "systemctl" || strings.Join(cmds[0].Args, " ") != "--user daemon-reload" {
		t.Fatalf("cmd[0] = %+v", cmds[0])
	}
	if cmds[1].Name != "systemctl" || strings.Join(cmds[1].Args, " ") != "--user enable --now kitty-bridge.service" {
		t.Fatalf("cmd[1] = %+v", cmds[1])
	}

	// Status
	statusOut, err := Status(cfg)
	if err != nil {
		t.Fatalf("Status(linux): %v", err)
	}
	if !strings.Contains(statusOut, "active (running)") {
		t.Fatalf("unexpected status output: %q", statusOut)
	}

	// Uninstall removes unit but preserves env
	cmds = nil
	if _, err := Uninstall(cfg); err != nil {
		t.Fatalf("Uninstall(linux): %v", err)
	}
	if fileExists(unitPath) {
		t.Fatalf("expected unit file %s to be removed", unitPath)
	}
	if !fileExists(envPath) {
		t.Fatalf("expected env file %s to be preserved", envPath)
	}
	if len(cmds) != 2 || strings.Join(cmds[0].Args, " ") != "--user disable --now kitty-bridge.service" {
		t.Fatalf("unexpected uninstall cmds: %+v", cmds)
	}

	// Status after uninstall reports not installed
	statusOut, err = Status(cfg)
	if err != nil {
		t.Fatalf("Status after uninstall: %v", err)
	}
	if !strings.Contains(statusOut, "not installed") {
		t.Fatalf("expected not installed message, got: %q", statusOut)
	}
}

func TestDarwinInstallStatusUninstall(t *testing.T) {
	tmp := t.TempDir()
	var cmds []recordedCmd
	runner := func(name string, args ...string) (string, error) {
		cmds = append(cmds, recordedCmd{Name: name, Args: append([]string(nil), args...)})
		if name == "launchctl" && len(args) > 0 && args[0] == "list" {
			return `"PID" = 12345;`, nil
		}
		return "", nil
	}

	cfg := Config{
		OS:             "darwin",
		HomeDir:        tmp,
		ExecutablePath: "/opt/homebrew/bin/kitty-bridge",
		Run:            runner,
	}

	if _, err := Install(cfg); err != nil {
		t.Fatalf("Install(darwin): %v", err)
	}

	plistPath := LaunchdPlistPath(tmp)
	plistBytes, err := os.ReadFile(plistPath)
	if err != nil {
		t.Fatalf("read plist: %v", err)
	}
	if !strings.Contains(string(plistBytes), "<string>/opt/homebrew/bin/kitty-bridge</string>") {
		t.Fatalf("unexpected plist:\n%s", string(plistBytes))
	}

	foundLoad := false
	for _, c := range cmds {
		if c.Name == "launchctl" && len(c.Args) == 3 && c.Args[0] == "load" && c.Args[1] == "-w" && c.Args[2] == plistPath {
			foundLoad = true
		}
	}
	if !foundLoad {
		t.Fatalf("expected launchctl load -w %s, got %+v", plistPath, cmds)
	}

	statusOut, err := Status(cfg)
	if err != nil {
		t.Fatalf("Status(darwin): %v", err)
	}
	if !strings.Contains(statusOut, "12345") {
		t.Fatalf("unexpected darwin status: %q", statusOut)
	}

	if _, err := Uninstall(cfg); err != nil {
		t.Fatalf("Uninstall(darwin): %v", err)
	}
	if fileExists(plistPath) {
		t.Fatalf("expected plist %s to be removed", plistPath)
	}
}

func TestMaintenanceServiceFailures(t *testing.T) {
	for _, platform := range []string{"linux", "darwin"} {
		t.Run(platform, func(t *testing.T) {
			home := t.TempDir()
			var commands []string
			cfg := Config{OS: platform, HomeDir: home, Run: func(name string, args ...string) (string, error) {
				commands = append(commands, name+" "+strings.Join(args, " "))
				if name == "launchctl" && args[0] == "print" {
					return "loaded", nil
				}
				return "", os.ErrPermission
			}}
			if err := RestartIfRunning(cfg); err != nil {
				t.Fatal(err)
			}
			if _, err := Uninstall(cfg); err != nil || len(commands) != 0 {
				t.Fatalf("contacted service manager without an installed unit %v, %v", commands, err)
			}
			path := SystemdUnitPath(filepath.Join(home, ".config"))
			restart := "systemctl --user try-restart kitty-bridge.service"
			if platform == "darwin" {
				path = LaunchdPlistPath(home)
				restart = "launchctl kickstart -k gui/"
			}
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("custom settings"), 0600); err != nil {
				t.Fatal(err)
			}
			if err := RestartIfRunning(cfg); err == nil || !strings.HasPrefix(commands[len(commands)-1], restart) {
				t.Fatalf("restart failure ignored %v %v", commands, err)
			}
			if _, err := Uninstall(cfg); err == nil {
				t.Fatal("stop failure ignored")
			}
			if got, err := os.ReadFile(path); err != nil || string(got) != "custom settings" {
				t.Fatal("unit changed after failure")
			}
		})
	}
}

func TestUnsupportedOS(t *testing.T) {
	cfg := Config{OS: "plan9", HomeDir: t.TempDir(), ExecutablePath: "/bin/kitty-bridge"}
	if _, err := Install(cfg); err == nil {
		t.Fatal("expected error for unsupported OS on Install")
	}
	if _, err := Uninstall(cfg); err == nil {
		t.Fatal("expected error for unsupported OS on Uninstall")
	}
	if _, err := Status(cfg); err == nil {
		t.Fatal("expected error for unsupported OS on Status")
	}
}

func TestTailscaleServiceOverridesCloudflare(t *testing.T) {
	for _, platform := range []string{"linux", "darwin"} {
		t.Run(platform, func(t *testing.T) {
			home := t.TempDir()
			configDir := filepath.Join(home, ".config")
			env := EnvFilePath(configDir)
			cf := CloudflaredConfigPath(home)
			for path, content := range map[string]string{env: "KITTY_BRIDGE_TUNNEL=1\n", cf: "tunnel: example\n"} {
				if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(content), 0600); err != nil {
					t.Fatal(err)
				}
			}
			var commands []string
			_, err := Install(Config{
				OS: platform, HomeDir: home, ExecutablePath: "/bin/kitty-bridge", TailscalePort: 9876,
				Run: func(name string, args ...string) (string, error) {
					commands = append(commands, strings.Join(args, " "))
					return "", nil
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			path := LaunchdPlistPath(home)
			if platform == "linux" {
				path = SystemdUnitPath(configDir)
				if commands[len(commands)-1] != "--user restart kitty-bridge.service" {
					t.Fatalf("did not restart with private settings: %v", commands)
				}
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(data), "KITTY_BRIDGE_TUNNEL") {
				t.Fatalf("auto-enabled Cloudflare in %s", data)
			}
			for _, arg := range []string{"-qr=false", "-tailscale", "-addr=127.0.0.1:9876", "-tunnel=false", "-tunnel-name=", "-public-url="} {
				if !strings.Contains(string(data), arg) {
					t.Errorf("missing %q in %s", arg, data)
				}
			}
			if saved, err := os.ReadFile(env); err != nil || string(saved) != "KITTY_BRIDGE_TUNNEL=1\n" {
				t.Errorf("changed existing env: %q, %v", saved, err)
			}
		})
	}
}
