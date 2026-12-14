package main

import (
	"strings"

	lg "charm.land/lipgloss/v2"
)

var (
	accent = lg.NewStyle().Bold(true).Foreground(lg.Color("#19BDA8"))
	dim    = lg.NewStyle().Foreground(lg.Color("#8190A3"))
	warn   = lg.NewStyle().Bold(true).Foreground(lg.Color("#E9A344"))
	strong = lg.NewStyle().Bold(true)
	badge  = lg.NewStyle().Bold(true).Background(lg.Color("#19BDA8")).Foreground(lg.Color("#081E23"))
)

func (m *uiModel) t(en, zh string) string {
	if m.zh {
		return zh
	}
	return en
}

func rule(w int) string { return dim.Render(strings.Repeat("─", max(0, w))) }

func spread(left, right string, w int) string {
	gap := w - lg.Width(left) - lg.Width(right)
	if gap < 1 {
		return left
	}
	return left + strings.Repeat(" ", gap) + right
}
