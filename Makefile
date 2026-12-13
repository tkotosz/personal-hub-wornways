# wornways' tasks. `test`, `lint` and `check` need nothing but Docker: their own PostgreSQL in their
# own Compose project (compose.test.yaml), apart from the platform.
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
TEST := docker compose -f compose.test.yaml
DEV := $(TEST) run --rm --no-TTY wornways-dev
PLATFORM_DIR ?= ../personal-hub

.PHONY: install test lint check down setup up stop deploy

install: ## npm dependencies into node_modules/ (from package-lock.json), in the image's Node
	$(TEST) build -q wornways-dev
	$(DEV) npm ci --no-audit --no-fund --loglevel=error

test: install ## Every test (Vitest): unit, the database, the CLI's library and a real render
	$(DEV) npx vitest run < /dev/null

lint: install ## TypeScript (strict, no emit) and Prettier
	$(DEV) sh -c 'npx tsc --noEmit && npx prettier --check .' < /dev/null

check: test lint ## Everything, plus npm audit
	$(DEV) npm audit --omit=dev --audit-level=high < /dev/null

down: ## Stop and remove the test database
	$(TEST) down -v

setup: ## Create .env, the database, broker user and service token (in the running platform)
	PLATFORM_DIR=$(PLATFORM_DIR) bin/setup

up: setup ## Build and start wornways next to the platform, then compose the gateways' schemas
	docker compose up -d --build --wait wornways wornways-migrate wornways-worker
	$(MAKE) -C $(PLATFORM_DIR) compose-schema

stop: ## Stop wornways on the platform (its data stays)
	docker compose down

deploy: ## Deploy the latest main commit to the server once its image is on Docker Hub
	PLATFORM_DIR=$(PLATFORM_DIR) bin/deploy
