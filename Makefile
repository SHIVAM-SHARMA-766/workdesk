SHELL := /bin/bash
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/SHIVAM-SHARMA-766/workdesk/internal/server.Version=$(VERSION)
DEV_DB  := postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable
TEST_DB := postgres://workdesk:workdesk@127.0.0.1:55432/workdesk_test?sslmode=disable
DEV_ENV := WORKDESK_ENV=dev WORKDESK_DATABASE_URL='$(DEV_DB)' WORKDESK_MASTER_KEY=$$(cat .dev-master-key)

.PHONY: help db db-down run owner web-dev web build release test test-go test-web deploy bootstrap

help: ## list targets
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

db: ## start local Postgres (docker compose)
	docker compose up -d --wait
	@docker compose exec -T db psql -U workdesk -tc "SELECT 1 FROM pg_database WHERE datname='workdesk_test'" | grep -q 1 \
	  || docker compose exec -T db psql -U workdesk -c "CREATE DATABASE workdesk_test"

db-down: ## stop local Postgres
	docker compose down

.dev-master-key:
	@umask 077 && openssl rand -base64 32 > .dev-master-key

run: db .dev-master-key ## run the app on :8080 (dev mode)
	$(DEV_ENV) go run ./cmd/workdesk serve

owner: db .dev-master-key ## create the local owner: make owner EMAIL=you@example.com
	$(DEV_ENV) go run ./cmd/workdesk user create -email $${EMAIL:?set EMAIL=you@example.com}

web-dev: ## Vite dev server on :5173 (proxies /api to :8080)
	cd web && npm run dev

web: ## build the SPA into web/dist
	cd web && npm ci --no-audit --no-fund && npm run build

build: ## local binary in bin/
	go build -trimpath -ldflags '$(LDFLAGS)' -o bin/workdesk ./cmd/workdesk

release: web ## production binary: SPA embedded, linux/amd64, static
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags '$(LDFLAGS)' -o dist/workdesk-linux-amd64 ./cmd/workdesk
	@ls -lh dist/workdesk-linux-amd64

test: db test-go test-web ## all tests; Actions is unavailable, so run before every push

test-go:
	go vet ./...
	WORKDESK_TEST_DATABASE_URL='$(TEST_DB)' go test -race -count=1 ./...

test-web:
	cd web && npm run typecheck

deploy: release ## ship to the Phoenix VM (scripts/deploy.sh)
	./scripts/deploy.sh dist/workdesk-linux-amd64 $(VERSION)

VM_HOST ?= ubuntu@129.146.47.130
VM_KEY  ?= $(HOME)/.ssh/oci-ampere

bootstrap: ## one-time VM setup (swap, Postgres, Caddy, units, firewall); survives SSH drops
	ssh -i $(VM_KEY) $(VM_HOST) 'mkdir -p /tmp/wd'
	scp -q -i $(VM_KEY) -r deploy scripts/server-bootstrap.sh $(VM_HOST):/tmp/wd/
	ssh -i $(VM_KEY) $(VM_HOST) 'sudo systemctl reset-failed wd-bootstrap 2>/dev/null; sudo systemd-run --unit=wd-bootstrap --collect -p StandardOutput=file:/var/log/workdesk-bootstrap.log -p StandardError=file:/var/log/workdesk-bootstrap.log bash /tmp/wd/server-bootstrap.sh /tmp/wd/deploy'
	@echo "Running on the VM as unit wd-bootstrap. Follow with:"
	@echo "  ssh -i $(VM_KEY) $(VM_HOST) sudo tail -f /var/log/workdesk-bootstrap.log"
