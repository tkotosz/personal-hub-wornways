# wornways' tasks. `test`, `lint` and `check` need only Docker: their own PostgreSQL in their
# own Compose project (compose.test.yaml), apart from the platform.
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
TEST := docker compose -f compose.test.yaml
DEV := $(TEST) run --rm --no-TTY wornways-dev

.PHONY: install test lint check down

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
