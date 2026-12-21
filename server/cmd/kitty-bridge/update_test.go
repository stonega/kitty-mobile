package main

import (
	"strings"
	"testing"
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
