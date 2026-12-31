package tunnel

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"go.yaml.in/yaml/v3"
)

// NamedRouteEdit keeps the reviewed file private until the user saves the plan.
type NamedRouteEdit struct {
	Before, After     NamedRoute
	OldPort, Port     string
	Replacement       CloudflaredTunnel
	original, updated []byte
}

var errConfigChanged = errors.New("Cloudflare config changed, reopen connection settings")

func (cfg cloudflaredConfig) dedicated() bool {
	if len(cfg.Ingress) == 1 {
		return true
	}
	if len(cfg.Ingress) != 2 {
		return false
	}
	last := cfg.Ingress[1]
	return last.Hostname == "" && last.Path == "" && last.Service == "http_status:404"
}

// CanSwitchTunnel avoids offering to create a new tunnel when the current
// configuration also publishes other services.
func (r NamedRoute) CanSwitchTunnel() bool {
	cfg, err := readCloudflaredConfig(r.ConfigPath)
	return err == nil && cfg.dedicated()
}

// Edit prepares a change to the selected ingress only. A zero replacement keeps
// the existing tunnel and its credentials, including nonstandard credential paths.
func (r NamedRoute) Edit(oldPort, port, host string, replacement CloudflaredTunnel) (*NamedRouteEdit, error) {
	if r.Name == "" || r != FindNamedRoute(oldPort) || !ValidHostname(host) {
		return nil, errConfigChanged
	}
	info, err := os.Lstat(r.ConfigPath)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("only regular Cloudflare config files can be edited")
	}
	data, err := os.ReadFile(r.ConfigPath)
	if err != nil {
		return nil, err
	}
	// Preserve comments, provider options and unrelated ingress rules. Never
	// silently discard additional YAML documents or modify aliased settings.
	dec := yaml.NewDecoder(bytes.NewReader(data))
	var doc yaml.Node
	var cfg cloudflaredConfig
	if dec.Decode(&doc) != nil || dec.Decode(new(yaml.Node)) != io.EOF || doc.Decode(&cfg) != nil {
		return nil, errors.New("expected a single Cloudflare config document")
	}
	before, index := cfg.namedRoute(r.ConfigPath, oldPort)
	if before != r {
		return nil, errConfigChanged
	}
	root := doc.Content[0]
	rules := configField(root, "ingress")
	if rules == nil || rules.Kind != yaml.SequenceNode || rules.Anchor != "" || index >= len(rules.Content) {
		return nil, errors.New("cannot edit inherited Cloudflare ingress rules")
	}
	for i, rule := range cfg.Ingress {
		if i != index && strings.EqualFold(rule.Hostname, host) {
			return nil, errors.New("another ingress already uses this hostname")
		}
	}
	target := rules.Content[index]
	if !setConfigScalar(target, "hostname", host) || !setConfigScalar(target, "service", "http://127.0.0.1:"+port) {
		return nil, errors.New("cannot edit inherited Cloudflare hostname or service")
	}
	after := r
	after.Hostname = host
	if replacement.ID != "" {
		// Moving other services to a different public tunnel requires manual review.
		if replacement.ID != r.Name && !cfg.dedicated() {
			return nil, errors.New("this tunnel has other routes, keep the current tunnel or change it manually")
		}
		if !setConfigScalar(root, "tunnel", replacement.ID) {
			return nil, errors.New("cannot edit inherited Cloudflare tunnel")
		}
		if configField(root, "credentials-file") == nil {
			root.Content = append(root.Content, &yaml.Node{Kind: yaml.ScalarNode, Value: "credentials-file"}, &yaml.Node{Kind: yaml.ScalarNode})
		}
		if !setConfigScalar(root, "credentials-file", replacement.CredentialsPath) {
			return nil, errors.New("cannot edit inherited Cloudflare credentials-file")
		}
		after.Name = replacement.ID
	}
	updated, err := yaml.Marshal(&doc)
	var check cloudflaredConfig
	if err != nil || yaml.Unmarshal(updated, &check) != nil {
		return nil, errors.New("could not prepare Cloudflare config")
	}
	if route, _ := check.namedRoute(r.ConfigPath, port); route != after {
		return nil, errors.New("another ingress takes priority over this hostname or port")
	}
	return &NamedRouteEdit{
		Before: r, After: after, OldPort: oldPort, Port: port,
		Replacement: replacement, original: data, updated: updated,
	}, nil
}

func configField(mapping *yaml.Node, key string) *yaml.Node {
	if mapping.Kind == yaml.MappingNode && mapping.Anchor == "" {
		for i := 0; i < len(mapping.Content); i += 2 {
			if mapping.Content[i].Value == key {
				return mapping.Content[i+1]
			}
		}
	}
	return nil
}

func setConfigScalar(mapping *yaml.Node, key, value string) bool {
	field := configField(mapping, key)
	if field == nil || field.Kind != yaml.ScalarNode || field.Anchor != "" {
		return false
	}
	field.SetString(value)
	return true
}

// Apply checks the snapshot again, makes a private backup, then atomically
// replaces the same file (.yml or .yaml) that the wizard reviewed.
func (e *NamedRouteEdit) Apply() (string, error) {
	path := e.Before.ConfigPath
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".kitty-bridge-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(e.updated)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || FindNamedRoute(e.OldPort) != e.Before {
		return "", errConfigChanged
	}
	current, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(current, e.original) {
		return "", errConfigChanged
	}
	backup, err := os.CreateTemp(dir, filepath.Base(path)+".bak.*")
	if err != nil {
		return "", err
	}
	_, err = backup.Write(current)
	if closeErr := backup.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(backup.Name())
		return "", err
	}
	return backup.Name(), os.Rename(tmp.Name(), path)
}
