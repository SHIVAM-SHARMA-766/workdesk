# Browser end-to-end checks

Real-browser checks of the flows unit tests cannot see. They drive a local
server with headless Chromium through `playwright-core`.

```sh
make db && make build
# local server on :18080 (dev env; see the Makefile's DEV_ENV)
WORKDESK_ENV=dev WORKDESK_ADDR=127.0.0.1:18080 WORKDESK_PUBLIC_URL=http://127.0.0.1:18080 \
  WORKDESK_DATABASE_URL=postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable \
  WORKDESK_MASTER_KEY=$(cat .dev-master-key) WORKDESK_SECURE_COOKIES=false WORKDESK_DATA_DIR=$PWD/data \
  bin/workdesk serve &

EMAIL=owner@… PASSWORD=… PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node e2e/scopes.cjs
```

- The first run sets up the owner's two-factor and keeps the secret in
  `e2e/.state/` (ignored by git). Later runs reuse it.
- Each run waits for a fresh 30-second TOTP window, because a code works once.
- Checks never send real email except where a file says so; invitations are
  created with a token written straight to the local database.
- Test data follows one convention so it can be found and removed: names
  start with `E2E `, people and customers use `@example.invalid`, company
  domains are `e2e-<tag>.example`. Each check removes what it made; tickets
  whose mail was really sent are deleted with their Message-IDs remembered
  (`forgotten_messages`) so the synced copies do not come back.
  `bin/workdesk cleanup-test-data` lists anything left over (and `-apply`
  removes it); after a full run it should list nothing.
