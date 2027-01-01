SHELL := /bin/sh

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
INSTALL_DIR ?= $(HOME)/.local/bin
ANDROID_HOME ?= $(HOME)/Android/Sdk
ANDROID_ARCHS ?= arm64-v8a

.PHONY: help build-server test-server install-local uninstall-local lint-scripts mobile-check build-apk

help:
	@echo "kitty-mobile Makefile targets:"
	@echo "  build-server     Build server/bin/kitty-bridge"
	@echo "  test-server      Run go vet and go test -race in server/"
	@echo "  install-local    Build from local source and install to INSTALL_DIR ($(INSTALL_DIR))"
	@echo "  uninstall-local  Remove installed binary and user service"
	@echo "  lint-scripts     Check POSIX shell syntax of scripts/*.sh"
	@echo "  mobile-check     Run TypeScript and mobile tests"
	@echo "  build-apk        Build Android release APK (arm64-v8a by default)"

build-server:
	@mkdir -p server/bin
	cd server && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$(VERSION)" -o bin/kitty-bridge ./cmd/kitty-bridge

test-server:
	cd server && go vet ./... && go test -race -v ./...

install-local: build-server
	mkdir -p "$(INSTALL_DIR)"
	@set -e; target="$(INSTALL_DIR)/kitty-bridge"; upgrade=0; \
	if [ -x "$$target" ] && ! cmp -s server/bin/kitty-bridge "$$target"; then upgrade=1; fi; \
	install -m 0755 server/bin/kitty-bridge "$$target"; \
	if [ "$$upgrade" = 1 ]; then "$$target" -ghostty-integration=upgrade; fi

uninstall-local:
	INSTALL_DIR="$(INSTALL_DIR)" sh scripts/uninstall.sh

lint-scripts:
	sh -n scripts/install.sh scripts/uninstall.sh

mobile-check:
	cd mobile && bunx tsc --noEmit && bun run test

build-apk:
	cd mobile/android && ANDROID_HOME="$(ANDROID_HOME)" ./gradlew assembleRelease -PreactNativeArchitectures=$(ANDROID_ARCHS)
