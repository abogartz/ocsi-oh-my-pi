# Memory for oh-my-pi (ocsi-oh-my-pi)

The oh-my-pi adapter for the
[opencode-self-improvement](https://github.com/abogartz/opencode-self-improvement)
memory engine: fourteen memory tools, relevant context, automatic turn-end and
compaction capture, native memory commands, and per-harness statistics.
Memories can be shared with OpenCode and upstream Pi
([ocsi-pi](https://github.com/abogartz/ocsi-pi)) in the same store and project
directory.

Extracted from the engine repository on 2026-12-09, where it shipped bundled
as `opencode-self-improvement`'s `./oh-my-pi` entry point from version 0.40.0.
This package is the maintained oh-my-pi adapter from that version onward.
Upstream Pi is served by ocsi-pi; dsh is served by
[ocsi-dsh](https://github.com/abogartz/ocsi-dsh).

Tested with **oh-my-pi 19.2.1**. The package pins the engine it was built
against (`opencode-self-improvement@0.59.38`) and declares that pin as a runtime
dependency, so installs do not silently pick up an incompatible engine.

## Install

```sh
omp plugin install ocsi-oh-my-pi
```

Then restart oh-my-pi. Release and load-test records are in
[DEVELOPMENT.md](DEVELOPMENT.md).

**Auto-capture is enabled by default in interactive/RPC sessions.** It makes an
additional call to your selected model using conversation text after a
best-effort credential scrub; thinking blocks and raw tool results are excluded.
In print/JSON mode the default request deadline does not fit oh-my-pi 19.2.1,
so those runs record a refusal before generation.

## Share an existing OpenCode store

Set `OPENCODE_MEMORY_DIR` to the same absolute directory in both launch
environments and start both harnesses in the same project directory. Use your
existing store path to retain its memories; the setting selects a store, it
does not copy or migrate one.

## Verify it

Run `/memory-report` to check status and per-harness statistics (`/memory`
belongs to oh-my-pi's built-in memory backend). `/repo-init` derives
build/test command memories. Have the session read a project file, save a
verified fact with `memory_remember`, and recall it in a fresh session with
`memory_recall`. Capture is selective — cooldowns, duplicate facts, and the
write gates can produce no new memory.

### Reading a DOCX on Windows

`C:/repo/src/report.docx:2-9` reads lines 2 through 9 of the converted
document. If the DOCX contains a ZIP entry named `1`, the compound selector
`C:/repo/src/report.docx:1:2,:9` reads lines 2 and 9 of that entry.

With the [Windows range lookup change](https://github.com/abogartz/ocsi-oh-my-pi/pull/199),
the second read can also return memory linked to the whole document and
count it as delivered. To avoid that lookup, extract entry `1` to a new
file named `src/member-1.txt` and read `C:/repo/src/member-1.txt:2,9`.
See [issue #202](https://github.com/abogartz/ocsi-oh-my-pi/issues/202).

## Configure or disable auto-capture

Create `oh-my-pi.json` in the memory directory and restart oh-my-pi after
editing:

```json
{
  "autoCapture": false,
  "injectBudget": 1200
}
```

Set `OMP_MEMORY_CONFIG` to an absolute JSON file path to use a different
location. To retain turn-end capture but disable capture during compaction,
set `"captureOnCompact": false`. Option types are validated at startup; see
the engine's
[shared options reference](https://github.com/abogartz/opencode-self-improvement/blob/main/docs/reference/options.md).

## Limits and removal

Capture uses the host SDK's default output budget. The shared request deadline
is 60 seconds, configurable with `"captureRequestTimeoutMs": 60000`; on exit
unfinished requests are aborted and recorded as `host_shutdown`.
`/memory-report` shows terminal reasons.

```sh
omp plugin uninstall ocsi-oh-my-pi
```

Uninstalling removes the registration, not your memory store.

## Working on the plugin

With oh-my-pi installed, run these commands from the checkout:

```sh
npm ci
npm run typecheck
omp plugin install .
omp plugin list
```

For a different working directory, pass the checkout's absolute path instead
of `.`. oh-my-pi treats local-directory installation as a link, so retain it.
For a packed installation that does not depend on a source checkout, run
`npm pack`, create an installation directory with a private `package.json`,
`npm install --ignore-scripts /absolute/path/ocsi-oh-my-pi-<version>.tgz`
there, then `omp plugin install` that directory's path.

Host SDKs are development dependencies and peer requirements, not shipped
runtime dependencies. The engine-side contract this adapter implements is
documented in the engine repository's
[adapter API guide](https://github.com/abogartz/opencode-self-improvement/blob/main/docs/reference/adapter-api.md).