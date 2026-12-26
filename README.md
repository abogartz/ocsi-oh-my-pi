# Memory for oh-my-pi (ocsi-oh-my-pi)

Adds 14 memory tools, relevant context and automatic capture to oh-my-pi.

## Install

Use oh-my-pi 19.2.1 on Bun 1.4.4 or later.

```sh
omp plugin install ocsi-oh-my-pi
```

If you used the bundled `opencode-self-improvement` plugin, unregister it
in oh-my-pi before restarting to avoid duplicate memory tools.
Restart oh-my-pi. The adapter pins [the memory engine](https://github.com/abogartz/opencode-self-improvement)
to an exact version in [package.json](https://github.com/abogartz/ocsi-oh-my-pi/blob/main/package.json).

**Auto-capture is enabled by default in interactive/RPC sessions.** It makes an
additional call to your selected model using conversation text after a
best-effort credential scrub; thinking blocks and raw tool results are excluded.
Normal provider charges apply. In print/JSON mode, oh-my-pi 19.2.1 cannot
honor the default request deadline and records a refusal before generation.

## Share a store with OpenCode and [Pi](https://github.com/abogartz/ocsi-pi)

Set `OPENCODE_MEMORY_DIR` to the same absolute path in all three hosts.
Launch them in the same project directory to share project memories.
Use the existing store path. Changing the setting does not migrate data.

## Verify it

Run `/memory-report` to check status and per-harness statistics (`/memory`
belongs to oh-my-pi's built-in memory backend). `/repo-init` derives
build/test command memories. Have the session read a project file, save a
verified fact with `memory_remember`, and recall it in a fresh session with
`memory_recall`. Capture is selective — cooldowns, duplicate facts, and the
write gates can produce no new memory.

## Configure or disable auto-capture

Create or edit `oh-my-pi.json` in the memory directory, then restart oh-my-pi.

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

Uninstalling leaves your memory store intact.

## Working on the plugin

See [development notes](https://github.com/abogartz/ocsi-oh-my-pi/blob/main/DEVELOPMENT.md#working-on-the-plugin) for setup, tests and releases.
