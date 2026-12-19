# Refurbished by Maghoul fork

Branch `refurbished` of this fork adds a **Certification studio** panel used to
issue signed refurbishment certificates. It is only active when the page is
served by the local issuing studio on `localhost` (see `tools/certify/` and
`docs/CERTIFICATES.md` in the private PS5 repository, where this fork is a
submodule). Everywhere else the tool behaves exactly like upstream.

## What is ours

- `js/refurbished/studio.js` — the panel (DOM built with text nodes only).
- The panel also has an **Intake pretest** mode: reads identity, runs the quick
  tests, takes a note and saves to the local inventory (`POST /api/intake`).
- `js/refurbished/capture.js` — pure helpers: tool info → device record, quick
  test state → results, stick circularity/centre/coverage, simulated data.
- `scss/refurbished.scss` — panel styles, scoped under `.rbm`.
- `test/refurbished/` — `node --test test/refurbished/`.

## Hooks in upstream files (keep these when merging upstream)

- `js/core.js`: `import './refurbished/studio.js'`; a `dstools:connected`
  event after the device info is rendered; a `dstools:disconnected` event at
  the end of `disconnect()`; `window.dstoolsSnapshot()` (read-only stick state
  and circularity data) and `window.dstoolsClearCircularity()`.
- `js/modals/quick-test-modal.js`: a `dstools:quicktest` event at the end of
  `_updateTestSummary()` with the current results.
- `js/utils.js`: `initAnalyticsApi` returns a no-op when
  `window.DSTOOLS_DISABLE_ANALYTICS` is set (the studio sets it on localhost).
- `gulpfile.js`: `scss/refurbished.scss` added to the stylesheet list.

## Updating from upstream

```bash
git fetch upstream && git merge upstream/main
npm ci && npm run build && node --test test/refurbished/
```

Conflicts, if any, are limited to the hook lines above.
