# Development notes

For capture sampling changes, run the [Bun wire test](CAPTURE-OPTIONS.md#working-on-the-plugin) alongside `npm test`.

Notes for anyone working on this adapter: what was verified, when, and which
pins the code depends on.

## Release flow verification: 2026-12-09

The first fully automated release ran end to end on this date, proving the
release flow before this adapter's extraction from
`opencode-self-improvement` cuts over. What was verified, in order:

1. A `fix:` commit (`af2de43`, normalizing the `repository` field to the spec
   object form) was pushed to `main`.
2. semantic-release computed the bump: next version 0.0.2 (release run
   48355721904).
3. The version-bump commit and the `v0.0.2` tag were pushed to `main` with a
   short-lived ocsi-triager App installation token: the `Main` ruleset
   requires PRs and lists the triager App as a bypass actor, so the default
   token would be refused.
4. npm accepted the publish through OIDC trusted publishing — no NPM_TOKEN
   anywhere — and signed a provenance statement (sigstore transparency log
   index 4312694770).
5. GitHub Release `v0.0.2` was created with generated notes.

`npm view ocsi-oh-my-pi version` reports 0.0.2. The package also carries a
`0.0.0-stage` version, published just before 0.0.1 (likely a staged publish
during setup); it is not the `latest` dist-tag and does not affect installs.

## Package load verification: 2026-12-09

The published package was installed from the npm registry into a scratch
project (`npm install ocsi-oh-my-pi@0.0.2`, which resolves the pinned engine
`opencode-self-improvement@0.59.38`) and loaded through a minimal oh-my-pi API
stub with a hermetic store (`OPENCODE_MEMORY_DIR`). All 14 memory tools and 2
commands registered; one `memory_remember` write passed the 4-gate write
pipeline and persisted; one `memory_recall` returned the row.

The real-harness install (`omp plugin install ocsi-oh-my-pi`) is deferred to
cutover: the working machine's oh-my-pi currently loads the pre-extraction
plugin (`opencode-self-improvement@0.59.38`), and installing both at once
would double-register the memory tools. The swap happens when the core
removal PR lands.

## Pins

Engine: `opencode-self-improvement@0.59.38` (exact pin). Adapter API version
`0.1.0`, asserted at load via `assertAdapterApiVersion`. oh-my-pi peers:
`@oh-my-pi/pi-ai@19.2.1`, `@oh-my-pi/pi-coding-agent@19.2.1`. Node floor
22.19.0 (the `node:sqlite` store lock); CI and the release workflow run Node
24.15.0.
