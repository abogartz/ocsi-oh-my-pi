# Development notes

Notes for anyone working on this adapter: what was verified, when, and which
pins the code depends on.

## Working on the plugin

With oh-my-pi installed, run these commands from the checkout.

```sh
npm ci
npm run typecheck
npm test
omp plugin install .
omp plugin list
```

For a different working directory, pass the checkout's absolute path instead
of `.`. oh-my-pi treats local-directory installation as a link, so retain it.
To try a packed installation, run `npm pack` in the checkout. Create a
separate directory with a `package.json` containing `{"private": true}`.
From that directory, substitute the path to your tarball and run

```sh
npm install --ignore-scripts "<path-to-the-tarball-from-npm-pack>"
omp plugin install ./node_modules/ocsi-oh-my-pi
omp plugin list
```

Keep the installation directory. oh-my-pi links to the package inside it.

Host SDKs are development dependencies and peer requirements, not shipped
runtime dependencies. The engine-side contract this adapter implements is
documented in the engine repository's
[adapter API guide](https://github.com/abogartz/opencode-self-improvement/blob/main/docs/reference/adapter-api.md).

### Capture limits

Capture uses the host SDK's default output budget. The shared request
deadline defaults to 60 seconds. Set `captureRequestTimeoutMs` in milliseconds
in `oh-my-pi.json` to change it. This example keeps turn-end capture,
disables compaction capture and sets a 30-second deadline.

```json
{
  "captureOnCompact": false,
  "captureRequestTimeoutMs": 30000,
  "injectBudget": 1200
}
```

## Adapter history

Extracted from the engine repository on 2026-12-09, where it shipped bundled
as `opencode-self-improvement`'s `./oh-my-pi` entry point from version 0.40.0.
This package is the maintained oh-my-pi adapter from that version onward.
Upstream Pi is served by ocsi-pi; dsh is served by
[ocsi-dsh](https://github.com/abogartz/ocsi-dsh).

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

`npm view ocsi-oh-my-pi version` reported 0.0.2 on December 9.
The package also carries a `0.0.0-stage` version, published just before 0.0.1
during setup. It lacks the `latest` tag and does not affect installs.

## Package load verification: 2026-12-09

The scratch project used `npm install ocsi-oh-my-pi@0.0.2` from the npm registry.
That release pinned engine 0.49.2. The package loaded through a minimal
oh-my-pi API stub with a hermetic store (`OPENCODE_MEMORY_DIR`). All 14 memory tools and 2
commands registered; one `memory_remember` write passed the 4-gate write
pipeline and persisted; one `memory_recall` returned the row.

## Registry install verification on 2026-12-24

On Windows, the README command installed adapter 0.0.30 with engine 0.55.1
in a fresh home. After restart, oh-my-pi offered all 14 memory tools, including
`memory_recall`, to a scripted provider. See the
[verification in core PR #820](https://github.com/abogartz/opencode-self-improvement/pull/820).

## Pins

Engine: `opencode-self-improvement@0.59.37` (exact pin). Adapter API version
`0.1.0`, asserted at load via `assertAdapterApiVersion`. oh-my-pi peers:
`@oh-my-pi/pi-ai@19.2.1`, `@oh-my-pi/pi-coding-agent@19.2.1`. Node floor
22.19.0 (the `node:sqlite` store lock); CI and the release workflow run Node
24.15.0.
