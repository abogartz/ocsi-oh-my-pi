# Native integration checks

Run `npm ci` and `npm run test:native` with Node 24.15.0, Bun 1.4.4 and
registry access. Each scenario gets a fresh project, home and memory store.
The model runs on loopback with scripted replies. The CLI and SDK runners
use `bun --no-install` to prevent implicit dependency downloads. The README
check still runs the explicit plugin install against the public registry.

- `install.test.mjs` reads the first shell block in the README. The pinned
  CLI installs the published adapter and a fresh CLI process must offer
  `memory_recall` to the model. This check needs the public registry.
- `shutdown.test.mjs` loads the **checkout** into the pinned SDK under Bun.
  It checks answered and cancelled requests, request timeout, a short print-mode
  grant and a failed lifetime probe.
  To check the store and evidence with the same parser as the engine, the
  test runner reads the pinned engine's internal source files. Recheck
  these test-only paths on engine upgrades.
- `lifecycle.test.mjs` runs three scenarios with persistent SDK sessions.
  It checks that switching or clearing transcripts retires previous grounding,
  aborting prompt preparation keeps memory out of an unrelated request,
  and shutdown waits for an admitted write despite cancellation. Each child
  runs its own loopback model and must report exactly one shutdown.
- `delivery.test.mjs` compares the tool result the model receives with
  the credit recorded for the memory. A clipped row is recorded as
  undelivered even if another row survives and earns credit. Disabled
  pulls earn no credit. With arguments-only matching, a matching filename
  works and a match in the file body alone does not.
- `gates.test.mjs` sends a failed command and a successful retry through
  the SDK with a scripted Bash tool. The model should receive the related
  memory only on success. The learning must link both calls in order.
- `usage.test.mjs` checks that repeated usage totals in a streamed reply
  count once. It cancels a turn during preparation, reopens the saved
  session in a second process and checks individual usage receipts and
  totals through shutdown.
- `compaction.test.mjs` checks anchors, an empty store, a custom summary,
  a later hook and an aborted attempt followed by successful compaction.
  The loopback provider declines server-side compaction so the SDK uses
  its own summarizer.
- `capture-boundaries.test.mjs` holds a turn-end capture open while the
  session navigates its tree, branches or switches away and back. The old
  capture must still write its fact, and a new ungrounded write must fail.
  Six compaction cases check ordinary and overridden summaries, cancellation,
  disabled capture, and shutdown before or after the answer. The tests wait
  for provider requests, stored facts and capture receipts. Each child has
  a 45-second watchdog.
- `provider.test.mjs` exercises a registered capture provider. Success must
  store the fact. Error completions and thrown exceptions must leave the
  store empty and keep provider details out of logs and evidence.
- `child.test.mjs` tests the watchdog independently. Each child reports
  the phase, elapsed time and exit status. A timeout also names the limit
  and includes the child's output, even if it already printed PASS.
  After exit, inherited pipes have a separate five-second drain limit.

To run without registry downloads after setup, use
`node --test --test-concurrency=1 native/child.test.mjs native/capture-boundaries.test.mjs native/compaction.test.mjs native/provider.test.mjs native/shutdown.test.mjs native/lifecycle.test.mjs native/delivery.test.mjs native/gates.test.mjs native/usage.test.mjs`.

The [original Oh My Pi scenarios](https://github.com/abogartz/opencode-self-improvement/tree/3d48b1dac0cd03d00b1be1b1f02bb34dbe9a49a0/integration/oh-my-pi),
session setup and capture wait helper were adapted from the engine
under the [MIT license](LICENSE).
