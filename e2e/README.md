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

## Which checks to run

`scripts/e2e.sh` runs them (needs `EMAIL`, `PASSWORD`, `PLAYWRIGHT_CORE`):

- `scripts/e2e.sh quick` for a small change: four smoke checks (sign-in, ticket
  list, new ticket, wording) plus the checks mapped to the files changed since
  `origin/main` (uncommitted and new files too) in `e2e/areas.txt`. A changed
  or new check runs itself. Files no check is mapped to are listed; map them
  or go full.
- `scripts/e2e.sh full` for a big change (a migration on shared tables, sign-in
  or permissions, shared components, `e2e/lib.cjs`) and after every few quick
  runs. Checks that change workspace-wide settings run one at a time first,
  the rest three at a time (`-j N`). About 6 minutes.
- `scripts/e2e.sh <check>...` for just those.

Checks that run beside others must not pick "the newest ticket" (it may be
another check's throwaway one): filter out `@example.invalid` requesters.

- The first run sets up the owner's two-factor and keeps the secret in
  `e2e/.state/` (ignored by git). Later runs reuse it.
- A sign-in waits for a fresh 30-second TOTP window, because a code works once.
  So the owner's session cookies are kept in `e2e/.state/owner-session.json`
  and reused while valid; `signIn(page, { fresh: true })` (or
  `E2E_FRESH_SIGNIN=1`) always signs in, for checks that count or end sessions.
- Checks never send real email except where a file says so; invitations are
  created with a token written straight to the local database.
- Test data follows one convention so it can be found and removed: names
  start with `E2E `, people and customers use `@example.invalid`, company
  domains are `e2e-<tag>.example`. Each check removes what it made; tickets
  whose mail was really sent are deleted with their Message-IDs remembered
  (`forgotten_messages`) so the synced copies do not come back.
  `bin/workdesk cleanup-test-data` lists anything left over (and `-apply`
  removes it); after a full run it should list nothing.
