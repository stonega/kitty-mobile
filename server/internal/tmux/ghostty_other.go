//go:build !darwin

package tmux

func (b *Backend) focusGhosttyBestEffort(sockPath, paneID string) {}
