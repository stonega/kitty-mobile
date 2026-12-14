package main

import (
	"time"

	tea "charm.land/bubbletea/v2"
)

type pulse time.Time

type uiModel struct {
	zh bool
}

func tick() tea.Cmd {
	return tea.Tick(time.Second, func(t time.Time) tea.Msg { return pulse(t) })
}
