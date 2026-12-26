# Service worker behavior

Project Freedom's service worker caches a versioned application shell so the PWA can start offline after a successful install.

## Cache contract

- The cache name in `sw.js` versions the shell as a unit.
- `FILES` is the authoritative precache list. Add a file only when it is safe and useful to cache as a public app asset.
- Versioned asset URLs (for example `app.js?v=100`) must match the versions referenced by the HTML shell.
- Install uses `cache.addAll` and activates the new worker only after every required shell asset is cached. A failed install must not activate a partially cached shell.
- Activation removes only older caches with the `project-freedom-shell-` prefix.
- Fetch handling is limited to same-origin GET requests inside the registered app scope. Non-GET, cross-origin, and out-of-scope requests are left to the browser.
- Network responses are cached only for known shell assets and only when the response is successful and its cache headers permit storage. Cache write failures do not break a successful network response.
- When offline, the worker first tries the requested cached asset and then falls back to the cached app entry point for in-scope navigations.

## Regression tests

Run `npm test` with Node.js 22 or newer. `tests/service-worker.test.js` executes the worker in a VM harness and verifies installation, activation, cache-write failure behavior, offline fallback, and request scope.

The precache test derives the versioned `app.js` URL from the worker's actual `FILES` list and verifies that every listed asset exists. Do not hardcode assets that are absent from the manifest; add an asset to `FILES` only when the application actually ships it.
