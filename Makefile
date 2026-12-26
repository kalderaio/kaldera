GO_MODULES := contracts/go shared platform edge

.PHONY: e2e-assistant-drafts e2e-site-data e2e-gateway-mapping e2e-edge-seedlink e2e-mfa e2e-camera-recording e2e-infrasound e2e-broadcast e2e-aviation e2e-obslog e2e-lahar e2e-alarms e2e-gas e2e-deformation e2e-similarity e2e-momenttensor e2e-event-model e2e-thermal e2e-asl e2e-forecast e2e-planner e2e-twin e2e-twin-volcano e2e-twin-thermal notebooks-up notebooks-down notebooks-test e2e-notebooks e2e-station-access edge-tags e2e-access e2e-update e2e-programs e2e-capture edge-dist edge-rust-check build vet test fmt check stack-up stack-down e2e e2e-waveform demo demo-down loadtest iam-smoke console-dev console-build location-tools pride-pppar

build:
	@for m in $(GO_MODULES); do echo "build $$m"; (cd $$m && go build ./...) || exit 1; done

vet:
	@for m in $(GO_MODULES); do echo "vet $$m"; (cd $$m && go vet ./...) || exit 1; done

test:
	@for m in $(GO_MODULES); do echo "test $$m"; (cd $$m && go test ./...) || exit 1; done

fmt:
	@gofmt -l -w $(GO_MODULES)

check: build vet test deploy-check
	@if command -v cargo > /dev/null; then $(MAKE) --no-print-directory edge-rust-check; else echo "cargo not found: Rust SDK not checked"; fi
	@echo "check ok"

.PHONY: deploy-check
deploy-check:
	kubectl kustomize deploy/k8s/overlays/office > /dev/null
	kubectl kustomize deploy/strimzi/overlays/office > /dev/null
	@for d in deploy/data deploy/rook-ceph deploy/secrets deploy/gitops/apps deploy/cluster/argocd deploy/remote-access/headscale deploy/k8s/overlays/national deploy/strimzi/overlays/national \
		deploy/gitops/openstack deploy/openstack/data deploy/openstack/secrets deploy/openstack/storage deploy/openstack/streaming deploy/openstack/platform deploy/openstack/remote-access; do \
		kubectl kustomize $$d > /dev/null || exit 1; done
	deploy/mirror/bundle_test.sh > /dev/null
	deploy/mirror/check_refs.sh
	python3 deploy/releases/release_test.py
	python3 deploy/releases/release.py check

edge-rust-check:
	cd edge/sdk/rust && cargo fmt --check && cargo clippy --offline --all-targets -- -D warnings && cargo test --offline --quiet

stack-up:
	scripts/local/stack-up.sh

stack-down:
	scripts/local/stack-down.sh

e2e-update:
	scripts/e2e/update.sh

e2e-programs:
	scripts/e2e/programs.sh

notebooks-up:
	scripts/local/notebooks.sh up

notebooks-down:
	scripts/local/notebooks.sh down

notebooks-test:
	docker run --rm -v "$(CURDIR)/deploy/notebooks/hub:/t:ro" -w /t -e PYTHONDONTWRITEBYTECODE=1 kaldera-local-notebook-hub python -m unittest

e2e-notebooks: notebooks-test
	scripts/e2e/notebooks.sh

e2e-access:
	scripts/e2e/access.sh

e2e-planner:
	scripts/e2e/planner.sh

e2e-deformation:
	scripts/e2e/deformation.sh

e2e-similarity:
	scripts/e2e/similarity.sh

e2e-momenttensor:
	scripts/e2e/momenttensor.sh

e2e-event-model:
	scripts/e2e/event-model.sh

e2e-thermal:
	scripts/e2e/thermal.sh

e2e-asl:
	scripts/e2e/asl.sh

e2e-infrasound:
	scripts/e2e/infrasound.sh

e2e-forecast:
	scripts/e2e/forecast.sh

e2e-twin:
	scripts/e2e/twin.sh

e2e-twin-volcano:
	scripts/e2e/twin-volcano.sh

e2e-twin-thermal:
	scripts/e2e/twin-thermal.sh

e2e-broadcast:
	scripts/e2e/broadcast.sh

e2e-aviation:
	scripts/e2e/aviation.sh

e2e-obslog:
	scripts/e2e/obslog.sh

e2e-assistant-drafts:
	scripts/e2e/assistant-drafts.sh

e2e-lahar:
	scripts/e2e/lahar.sh

e2e-alarms:
	scripts/e2e/alarms.sh

e2e-gas:
	scripts/e2e/gas.sh

e2e-station-access:
	scripts/e2e/station-access.sh

e2e-mfa:
	scripts/e2e/mfa.sh

e2e-camera-recording:
	scripts/e2e/camera-recording.sh

e2e:
	scripts/e2e/platform.sh

e2e-waveform:
	scripts/e2e/waveform.sh

e2e-gateway-mapping:
	scripts/e2e/gateway-mapping.sh

e2e-edge-seedlink:
	scripts/e2e/edge-seedlink.sh

e2e-site-data:
	scripts/e2e/site-data.sh

demo:
	scripts/local/demo.sh up

location-tools:
	scripts/tools/build-location-tools.sh

pride-pppar:
	scripts/tools/build-pride.sh

demo-down:
	scripts/local/demo.sh down

loadtest:
	scripts/test/loadtest.sh $(or $(STATIONS),50) $(or $(SECONDS),60)

iam-smoke:
	scripts/test/iam-smoke.sh

console-dev:
	cd console && npm run dev

EDGE_TARGETS ?= linux/arm64 linux/arm/7 linux/arm/6 linux/amd64
EDGE_TAG = $(shell git describe --tags --match 'edge-v[0-9]*' --dirty 2>/dev/null)
EDGE_VERSION ?= $(if $(EDGE_TAG),$(patsubst edge-v%,%,$(EDGE_TAG)),0.0.0-dev.$(shell git rev-parse --short=7 HEAD))
EDGE_TAGS ?= ts_omit_aws,ts_omit_kube,ts_omit_ssh,ts_omit_taildrop,ts_omit_drive,ts_omit_tap,ts_omit_tpm,ts_omit_wakeonlan,ts_omit_webclient,ts_omit_relayserver,ts_omit_capture,ts_omit_appconnectors,ts_omit_advertiseexitnode,ts_omit_advertiseroutes,ts_omit_bird,ts_omit_clientupdate,ts_omit_completion,ts_omit_systray,ts_omit_synology,ts_omit_posture,ts_omit_syspolicy,ts_omit_oauthkey,ts_omit_identityfederation,ts_omit_doctor,ts_omit_netlog,ts_omit_logtail,ts_omit_captiveportal,ts_omit_debugeventbus,ts_omit_portlist,ts_omit_useexitnode,ts_omit_useroutes,ts_omit_outboundproxy,ts_omit_cli,ts_omit_qrcodes,ts_omit_cloud
edge-tags:
	@echo $(EDGE_TAGS)

edge-dist:
	@for t in $(EDGE_TARGETS); do \
		os=$${t%%/*}; rest=$${t#*/}; arch=$${rest%%/*}; arm=$$(echo $$rest | cut -s -d/ -f2); \
		out=dist/edge/$$os-$$arch$${arm:+v$$arm}; mkdir -p $$out; \
		echo "agent $(EDGE_VERSION) $$t"; \
		(cd edge && GOOS=$$os GOARCH=$$arch GOARM=$$arm CGO_ENABLED=0 go build -trimpath -tags $(EDGE_TAGS) -ldflags "-s -w -X github.com/openkaldera/kaldera/edge/stationagent.Version=$(EDGE_VERSION)" -o ../$$out/agent ./cmd/agent) || exit 1; \
	done

console-build:
	cd console && npm run build && npm test

VERSION ?= $(shell python3 deploy/releases/release.py version)
REGISTRY ?= ghcr.io/$(shell git remote get-url origin 2>/dev/null | sed -nE 's|.*github\.com[:/]([^/]+)/.*|\1|p' | tr A-Z a-z)/kaldera
UPSTREAM ?= public
PLATFORMS ?= linux/amd64

.PHONY: images release release-sign release-plan e2e-version
images:
	python3 deploy/releases/release.py build --version $(VERSION) --registry $(REGISTRY) --upstream $(UPSTREAM) \
		--platforms $(PLATFORMS) $(if $(ONLY),--only $(ONLY))

e2e-version:
	scripts/e2e/version.sh

.PHONY: e2e-assistant-views
e2e-assistant-views:
	scripts/e2e/assistant-views.sh

.PHONY: e2e-assistant-classification
e2e-assistant-classification:
	scripts/e2e/assistant-classification.sh

.PHONY: e2e-assistant assistant-eval
e2e-assistant:
	scripts/e2e/assistant.sh

assistant-eval:
	cd platform && ASSISTANT_EVAL_MODEL=$(MODEL) go test ./internal/assistant -run '^TestEval' -count=1 -v -timeout 30m

release:
	python3 deploy/releases/release.py sign --check
	python3 deploy/releases/release.py build --push --version $(VERSION) --registry $(REGISTRY) --upstream $(UPSTREAM) \
		--platforms $(PLATFORMS) $(if $(REBUILD),--rebuild $(REBUILD))
	python3 deploy/releases/release.py sign deploy/releases/v$(VERSION).yaml

release-sign:
	python3 deploy/releases/release.py sign deploy/releases/v$(VERSION).yaml

release-plan:
	python3 deploy/releases/release.py inputs --version $(VERSION) --upstream $(UPSTREAM) --platforms $(PLATFORMS)

.PHONY: docs-translations
docs-translations:
	@node scripts/tools/docs-translations.mjs

.PHONY: vulnerability-scan
vulnerability-scan:
	scripts/tools/vulnerability-scan.sh $(VULN_PARTS)

PYTHON ?= python3

.PHONY: python-check
python-check:
	cd platform/sdk/python && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && PYTHONPATH=. $(PYTHON) -m pytest -q
	cd edge/sdk/python && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && PYTHONPATH=. $(PYTHON) -m pytest -q
	cd services/rsam && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/spectral && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/magnitude && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/classifier && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/detector && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/locator && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/mlpicker && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/deformation && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/similarity && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/momenttensor && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/asl && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/infrasound && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/forecast && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	cd services/thermal && $(PYTHON) -m ruff check . && $(PYTHON) -m ruff format --check . && $(PYTHON) -m mypy && $(PYTHON) -m pytest -q tests
	$(PYTHON) -m ruff check --line-length 120 --select E,W,F,I,N,UP,B,SIM,ANN,RUF scripts/test/acceptance
	$(PYTHON) -m ruff format --check --line-length 120 scripts/test/acceptance
	$(PYTHON) -m mypy --strict --ignore-missing-imports scripts/test/acceptance
	$(PYTHON) -m ruff check --line-length 120 --select E,W,F,I,N,UP,B,SIM,ANN,RUF scripts/replay
	$(PYTHON) -m ruff format --check --line-length 120 scripts/replay
	cd scripts/replay && $(PYTHON) -m mypy --strict --ignore-missing-imports . && $(PYTHON) -m pytest -q .

e2e-capture:
	scripts/e2e/capture.sh
