# Every command runs in a container (compose project safeconduct-dev); nothing is
# installed on the machine. Only `make deps` and the manual `make live-probe` and `make find-probe` have network access.
SHELL := /bin/sh
# Files written in the container must belong to you: with rootless Docker that is
# the container's root, otherwise your own user and group.
ifeq ($(shell docker info --format '{{.SecurityOptions}}' 2>/dev/null | grep -c rootless),1)
export HOST_UID := 0
export HOST_GID := 0
else
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
endif
export COMPOSE_IGNORE_ORPHANS := 1

COMPOSE := docker compose -p safeconduct-dev -f compose.yaml
ONLINE  := $(COMPOSE) run --rm extension-toolbox
RUN     := $(COMPOSE) run --rm extension-offline

.DEFAULT_GOAL := help
.PHONY: help deps build typecheck lint test e2e icons shots zip check clean shell live-probe find-probe

help: ## Show the targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

node_modules/.package-lock.json: package.json package-lock.json
	$(ONLINE) npm ci
	@touch $@

deps: node_modules/.package-lock.json ## Install the packages (the only step with network access)

# A development build talks to a dashboard (and an API) on another address:
#   make build DASHBOARD=http://localhost:3000 API=http://localhost:8080
# Its manifest also lets that dashboard's pages message the extension. `make zip` refuses to pack one.
build: deps ## Build the extension into dist/ and the helper packages. DASHBOARD=... [API=...]: a development build
	$(RUN) npm run build

typecheck: deps ## Type-check everything
	$(RUN) npm run typecheck

lint: typecheck ## The same as typecheck (strict compiler settings are the lint)

test: deps ## Unit tests
	$(RUN) npm test

e2e: build ## End-to-end tests: the built extension in headless Chromium, local fixtures only
	$(RUN) npm run e2e

icons: deps ## Draw the PNG icons again from the mark in src/icons/*.svg (they are committed)
	$(RUN) node scripts/icons.mjs

shots: build ## Pictures of every popup screen, dark and light, into shots/ (the popup tests, saving what they see)
	SHOTS=shots $(RUN) npx playwright test popup find settings

zip: build ## The release zip of dist/
	$(RUN) npm run zip

check: typecheck test e2e zip ## Everything CI runs

# Manual, and with find-probe the only target besides deps that uses the network. Not part of check or CI.
live-probe: build ## By hand: what the extension does on the vendors' public demo pages (fake API, nothing submitted). URLS="..." adds pages
	$(ONLINE) node scripts/live-probe.mjs $(URLS)

# Manual too, with the network, and not part of check or CI.
find-probe: build ## By hand: what the popup's sitekey finder lists on real pages (the extension switched off, nothing solved or sent). URLS="..." names the pages
	$(ONLINE) node scripts/find-probe.mjs $(URLS)

shell: deps ## A shell in the toolbox (no network)
	$(RUN) bash

clean: ## Remove what the build and the tests wrote
	rm -rf dist release packages/*/dist test-results playwright-report shots
