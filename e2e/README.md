# GitCraft E2E Tests

Playwright end-to-end suite for the GitCraft desktop shell. Every spec drives
the real app UI against an in-page mock Tauri backend
(`e2e/fixtures/tauri-mock.ts`), so no Rust build and no real git repository are
needed — faults are injected per test with `injectCommandError` /
`injectCommandMock` / `injectCommandHang`.

## Running the suite

```sh
npm run test:e2e            # headless, all specs under e2e/tests
npm run test:e2e:headed     # watch the browser do it
npm run test:e2e:ui         # Playwright UI mode (watch + debugger)
```

Run a single spec (or filter by name):

```sh
npx playwright test --config=e2e/playwright.config.ts search-bar.spec.ts
npx playwright test --config=e2e/playwright.config.ts -g "error feedback"
```

## The persistent warm-vite workflow (recommended)

Specs run against `http://localhost:1420` — the Vite dev server that serves the
frontend. `vite.config.ts` pins port **1420**, and it is also the Tauri
`devUrl`, so one server serves both `tauri dev` and the e2e run. The Playwright
config declares:

```ts
webServer: {
  command: 'npm run dev',
  url: 'http://localhost:1420',
  reuseExistingServer: !process.env.CI,   // attach to a running server, don't cold-start
}
```

`reuseExistingServer` makes Playwright **attach to an already-running Vite dev
server instead of spawning its own**. The fast loop is therefore:

1. Start the dev server once and leave it running:

   ```sh
   npm run dev
   ```

2. Run e2e as often as you like. Each run reuses the warm server and skips the
   Vite cold start (dependency pre-bundling + first transform, ~10–30s):

   ```sh
   npm run test:e2e
   ```

Vite HMR keeps the warm server current with your edits, so you can change
frontend code and re-run e2e without restarting anything. If port 1420 is held
by something other than the dev server — or you simply want a clean slate —
stop the running `npm run dev` first; the next e2e run will start its own.

## Fixtures & helpers

- **`e2e/fixtures/tauri-mock.ts`** — the in-page Tauri backend mock.
  `setupOpenRepository(page, opts)` seeds a repository + commit history and
  opens it, which is what almost every spec starts from.
- **`e2e/fixtures/test-helpers.ts`** —
  - navigation/state: `enterGraphMode`, `openViaCommandPalette`, `autoConfirmDialogs`
  - backend-call assertions: `startCommandCapture` → `findCommand` /
    `getCapturedCommands` / `waitForCommand` (pair with `expect.poll(... .length)`
    to assert *how many* times a command fired — e.g. a Retry button click-through)
  - fault injection: `injectCommandError` (reject a command), `injectCommandMock`
    (canned response), `injectCommandHang` (keep a command in flight)
  - events & dialogs: `emitBackendEvent`, `openAppDialog`, `isAppDialogOpen`

## Conventions

- Specs live in `e2e/tests/*.spec.ts`. Keep each spec's header comment up to
  date — several retired surfaces are documented there as tombstones so the
  history of *why* a test disappeared is searchable.
- Assert through the real input channel (clicks, `page.keyboard.press`,
  `fill`) rather than calling component methods through `page.evaluate`; the
  only sanctioned `page.evaluate` pokes are the fault-injection helpers above.
- Tests must not touch the user's real repositories or the installed app — the
  mock backend is the only git surface.