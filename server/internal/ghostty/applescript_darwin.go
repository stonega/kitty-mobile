//go:build darwin

package ghostty

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

const asFieldSep = "\x1f"

type asTerminalRow struct {
	WindowID    string
	WindowName  string
	WindowFront bool
	TabID       string
	TabName     string
	TabIndex    int
	TabSelected bool
	TermID      string
	TermName    string
	TermFocused bool
	WorkingDir  string
	TTY         string
	PID         int
}

const ghosttyListScript = `on sanitize(val)
	if val is missing value then return ""
	set s to val as text
	set AppleScript's text item delimiters to {linefeed, return, character id 31}
	set parts to text items of s
	set AppleScript's text item delimiters to " "
	set out to parts as text
	set AppleScript's text item delimiters to ""
	return out
end sanitize

on run argv
	if application "Ghostty" is not running then
		return ""
	end if
	set sep to character id 31
	set linesOut to {}
	tell application "Ghostty"
		set frontID to ""
		try
			set frontID to id of front window
		end try
		repeat with w in windows
			set wID to ""
			try
				set wID to id of w
			end try
			set wName to ""
			try
				set wName to name of w
			end try
			set wFront to "0"
			if wID is frontID and frontID is not "" then set wFront to "1"
			repeat with t in tabs of w
				set tID to ""
				try
					set tID to id of t
				end try
				set tName to ""
				try
					set tName to name of t
				end try
				set tIdx to "0"
				try
					set tIdx to (index of t) as text
				end try
				set tSel to "0"
				try
					if selected of t then set tSel to "1"
				end try
				set focTermID to ""
				try
					set focTermID to id of focused terminal of t
				end try
				repeat with term in terminals of t
					set trmID to ""
					try
						set trmID to id of term
					end try
					set trmName to ""
					try
						set trmName to name of term
					end try
					set trmCwd to ""
					try
						set trmCwd to working directory of term
					end try
					set trmTTY to ""
					try
						set trmTTY to tty of term
					end try
					set trmPID to "0"
					try
						set trmPID to (pid of term) as text
					end try
					set trmFoc to "0"
					if trmID is focTermID and focTermID is not "" then set trmFoc to "1"
					set row to my sanitize(wID) & sep & my sanitize(wName) & sep & wFront & sep & my sanitize(tID) & sep & my sanitize(tName) & sep & tIdx & sep & tSel & sep & my sanitize(trmID) & sep & my sanitize(trmName) & sep & trmFoc & sep & my sanitize(trmCwd) & sep & my sanitize(trmTTY) & sep & trmPID
					set end of linesOut to row
				end repeat
			end repeat
		end repeat
	end tell
	set AppleScript's text item delimiters to linefeed
	set joined to linesOut as text
	set AppleScript's text item delimiters to ""
	return joined
end run`

const ghosttyFocusTerminalScript = `on run argv
	set targetID to item 1 of argv
	if application "Ghostty" is not running then
		error "Ghostty is not running"
	end if
	tell application "Ghostty"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with term in terminals of t
					if id of term is targetID then
						select tab t
						focus term
						activate window w
						return "ok"
					end if
				end repeat
			end repeat
		end repeat
	end tell
	error "terminal not found"
end run`

const ghosttySelectTabScript = `on run argv
	set targetID to item 1 of argv
	if application "Ghostty" is not running then
		error "Ghostty is not running"
	end if
	tell application "Ghostty"
		repeat with w in windows
			repeat with t in tabs of w
				if id of t is targetID then
					select tab t
					activate window w
					return "ok"
				end if
			end repeat
		end repeat
	end tell
	error "tab not found"
end run`

const ghosttyCloseTerminalScript = `on run argv
	set targetID to item 1 of argv
	if application "Ghostty" is not running then
		error "Ghostty is not running"
	end if
	tell application "Ghostty"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with term in terminals of t
					if id of term is targetID then
						close term
						return "ok"
					end if
				end repeat
			end repeat
		end repeat
	end tell
	error "terminal not found"
end run`

const ghosttyCloseTabScript = `on run argv
	set targetID to item 1 of argv
	if application "Ghostty" is not running then
		error "Ghostty is not running"
	end if
	tell application "Ghostty"
		repeat with w in windows
			repeat with t in tabs of w
				if id of t is targetID then
					close tab t
					return "ok"
				end if
			end repeat
		end repeat
	end tell
	error "tab not found"
end run`

const ghosttySetTitleScript = `on run argv
	set targetID to item 1 of argv
	set newTitle to item 2 of argv
	if application "Ghostty" is not running then
		error "Ghostty is not running"
	end if
	tell application "Ghostty"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with term in terminals of t
					if id of term is targetID then
						try
							set name override of term to newTitle
						on error
							perform action ("set_surface_title:" & newTitle) on term
						end try
						return "ok"
					end if
				end repeat
			end repeat
		end repeat
	end tell
	error "terminal not found"
end run`

const ghosttyPerformActionScript = `on run argv
	set targetID to item 1 of argv
	set actionStr to item 2 of argv
	if application "Ghostty" is not running then
		error "Ghostty is not running"
	end if
	tell application "Ghostty"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with term in terminals of t
					if id of term is targetID then
						perform action actionStr on term
						return "ok"
					end if
				end repeat
			end repeat
		end repeat
	end tell
	error "terminal not found"
end run`

const ghosttyLaunchScript = `on run argv
	set launchType to item 1 of argv
	set sourceTermID to item 2 of argv
	set splitDir to item 3 of argv
	set targetCwd to item 4 of argv
	set targetTitle to item 5 of argv
	if application "Ghostty" is not running then
		error "Ghostty is not running"
	end if
	set sep to character id 31
	tell application "Ghostty"
		set cfg to new surface configuration
		if targetCwd is not "" then
			set initial working directory of cfg to targetCwd
		end if
		set targetWin to missing value
		set targetTerm to missing value
		if sourceTermID is not "" then
			repeat with w in windows
				repeat with t in tabs of w
					repeat with term in terminals of t
						if id of term is sourceTermID then
							set targetWin to w
							set targetTerm to term
							exit repeat
						end if
					end repeat
					if targetTerm is not missing value then exit repeat
				end repeat
				if targetTerm is not missing value then exit repeat
			end repeat
		end if
		if targetWin is missing value then
			try
				set targetWin to front window
			end try
		end if
		if targetTerm is missing value and targetWin is not missing value then
			try
				set targetTerm to focused terminal of selected tab of targetWin
			end try
		end if

		set createdTerm to missing value
		if launchType is "os-window" then
			set newWin to new window with configuration cfg
			set createdTerm to focused terminal of selected tab of newWin
		else if launchType is "tab" then
			if targetWin is not missing value then
				set newTab to new tab in targetWin with configuration cfg
			else
				set newTab to new tab with configuration cfg
			end if
			set createdTerm to focused terminal of newTab
		else
			if targetTerm is not missing value then
				if splitDir is "right" then
					set createdTerm to split targetTerm direction right with configuration cfg
				else
					set createdTerm to split targetTerm direction down with configuration cfg
				end if
			else if targetWin is not missing value then
				set newTab to new tab in targetWin with configuration cfg
				set createdTerm to focused terminal of newTab
			else
				set newWin to new window with configuration cfg
				set createdTerm to focused terminal of selected tab of newWin
			end if
		end if

		if createdTerm is missing value then
			error "failed to create Ghostty terminal"
		end if
		if targetTitle is not "" then
			try
				set name override of createdTerm to targetTitle
			on error
				try
					perform action ("set_surface_title:" & targetTitle) on createdTerm
				end try
			end try
		end if
		set newID to ""
		try
			set newID to id of createdTerm
		end try
		set newTTY to ""
		try
			set newTTY to tty of createdTerm
		end try
		return newID & sep & newTTY
	end tell
end run`

func parseAppleScriptList(raw string) []asTerminalRow {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	var rows []asTerminalRow
	for line := range strings.SplitSeq(trimmed, "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, asFieldSep)
		if len(parts) < 13 {
			continue
		}
		tabIdx, _ := strconv.Atoi(strings.TrimSpace(parts[5]))
		pid, _ := strconv.Atoi(strings.TrimSpace(parts[12]))
		rows = append(rows, asTerminalRow{
			WindowID:    strings.TrimSpace(parts[0]),
			WindowName:  strings.TrimSpace(parts[1]),
			WindowFront: strings.TrimSpace(parts[2]) == "1",
			TabID:       strings.TrimSpace(parts[3]),
			TabName:     strings.TrimSpace(parts[4]),
			TabIndex:    tabIdx,
			TabSelected: strings.TrimSpace(parts[6]) == "1",
			TermID:      strings.TrimSpace(parts[7]),
			TermName:    strings.TrimSpace(parts[8]),
			TermFocused: strings.TrimSpace(parts[9]) == "1",
			WorkingDir:  strings.TrimSpace(parts[10]),
			TTY:         strings.TrimSpace(parts[11]),
			PID:         pid,
		})
	}
	return rows
}

func (b *Backend) appleScriptAvailable() bool {
	return !b.disableAppleScript
}

func (b *Backend) listGhosttyAppleScript(ctx context.Context) ([]asTerminalRow, error) {
	if !b.appleScriptAvailable() {
		return nil, errors.New("applescript disabled")
	}
	out, err := b.run(ctx, "osascript", "-e", ghosttyListScript)
	if err != nil {
		return nil, err
	}
	return parseAppleScriptList(string(out)), nil
}

func (b *Backend) focusTerminalAS(ctx context.Context, termID string) error {
	if !b.appleScriptAvailable() || termID == "" {
		return errors.New("applescript terminal unavailable")
	}
	_, err := b.run(ctx, "osascript", "-e", ghosttyFocusTerminalScript, "--", termID)
	return err
}

func (b *Backend) selectTabAS(ctx context.Context, tabID string) error {
	if !b.appleScriptAvailable() || tabID == "" {
		return errors.New("applescript tab unavailable")
	}
	_, err := b.run(ctx, "osascript", "-e", ghosttySelectTabScript, "--", tabID)
	return err
}

func (b *Backend) closeTerminalAS(ctx context.Context, termID string) error {
	if !b.appleScriptAvailable() || termID == "" {
		return errors.New("applescript terminal unavailable")
	}
	_, err := b.run(ctx, "osascript", "-e", ghosttyCloseTerminalScript, "--", termID)
	return err
}

func (b *Backend) closeTabAS(ctx context.Context, tabID string) error {
	if !b.appleScriptAvailable() || tabID == "" {
		return errors.New("applescript tab unavailable")
	}
	_, err := b.run(ctx, "osascript", "-e", ghosttyCloseTabScript, "--", tabID)
	return err
}

func (b *Backend) setTitleAS(ctx context.Context, termID, title string) error {
	if !b.appleScriptAvailable() || termID == "" {
		return errors.New("applescript terminal unavailable")
	}
	_, err := b.run(ctx, "osascript", "-e", ghosttySetTitleScript, "--", termID, title)
	return err
}

func (b *Backend) performActionAS(ctx context.Context, termID, action string) error {
	if !b.appleScriptAvailable() || termID == "" {
		return errors.New("applescript terminal unavailable")
	}
	_, err := b.run(ctx, "osascript", "-e", ghosttyPerformActionScript, "--", termID, action)
	return err
}

func (b *Backend) launchAS(ctx context.Context, launchType, sourceTermID, splitDir, cwd, title string) (termID, tty string, err error) {
	if !b.appleScriptAvailable() {
		return "", "", errors.New("applescript disabled")
	}
	out, err := b.run(ctx, "osascript", "-e", ghosttyLaunchScript, "--", launchType, sourceTermID, splitDir, cwd, title)
	if err != nil {
		return "", "", fmt.Errorf("ghostty applescript launch %s: %w", launchType, err)
	}
	parts := strings.Split(strings.TrimSpace(string(out)), asFieldSep)
	if len(parts) >= 1 {
		termID = strings.TrimSpace(parts[0])
	}
	if len(parts) >= 2 {
		tty = strings.TrimSpace(parts[1])
	}
	return termID, tty, nil
}
