//go:build !darwin && !linux

package ghostty

import "errors"

func readGraphicsFileSafe(_ string, _, _ int) ([]byte, error) {
	return nil, errors.New("graphics file transmission unsupported on this platform")
}
