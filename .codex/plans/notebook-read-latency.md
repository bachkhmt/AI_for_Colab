# Reduce notebook read latency and recover from a stalled Colab worker

## Evidence and scope
- The user's stored turn first called `get_cells({includeOutputs:true})` with no cell range. It timed out after 120 seconds. Two following requests timed out in `tools/list`, each after another 120 seconds.
- `colab_worker.py` awaits requests sequentially with no operation deadline. The JS timeout drops its pending promise but leaves the Python request running.
- Every `colab_call_tool` repeats discovery, in addition to discovery requested by the model and sidebar status polling.
- The existing real, signed-out public Colab smoke test passes. This does not establish the original notebook's response time or the exact reason its first call stalled.

## Acceptance criteria
1. Repeated tool calls use a short-lived, per-worker schema cache; concurrent discovery shares one request. Explicit connection and status checks refresh live schemas. Release, replacement, exit and errors invalidate the cache. No cache is shared between notebooks.
2. Discovery and reads have bounded deadlines (8 seconds discovery, 20 seconds notebook reads/edits; existing 120 seconds for execution, 75 seconds for user connection). Serialize dispatch per worker and start each deadline only when dispatched, so discovery queued behind a valid execution cannot abort it. Python cancels the awaited operation before the independent JS fallback deadline. Timed-out workers are closed and the notebook is marked disconnected; queued requests must not restart it.
3. Subsequent tool calls after a timeout fail immediately with actionable reconnect guidance. Never retry or replay a read, edit or execution automatically. Other notebook sessions continue operating; late results from an old worker cannot populate a new cache or dispatch calls to a replacement worker.
4. Keep existing execution permission checks and notebook isolation. Report that timed-out edits/executions may have completed remotely and need inspection before repeating.
5. Tell the model to initially read a small explicit cell range without outputs, then paginate, and request outputs only when needed. Preserve the actual tool schemas and explicitly requested arguments.
6. Show elapsed tool duration in activity updates and measure repeated read latency in the public Colab smoke test. Do not log tokens or notebook contents.

## Affected files
- `bridge/protocol.mjs`: attach stable codes to deadline/remote errors.
- `bridge/runtime.mjs`: operation budgets, worker shutdown, cache lifecycle, stale worker guards, timing, failure guidance.
- `bridge/server.mjs`: explicitly refresh schemas for status probes.
- `bridge/colab_worker.py`: bounded operations with `asyncio.wait_for`, timeout response and worker teardown.
- `bridge/policy.mjs`: bounded initial read and no blind retry instructions.
- `tests/sidebar.test.mjs`, new focused tests/helpers as needed: behavioral regression tests written before implementation.
- `scripts/smoke-colab.mjs`: repeated bounded read measurements.
- `README.md`: reading and timeout/reconnect behavior.

## Verification
1. Delegate this plan to `kit-plan-critic` before implementation; incorporate findings.
2. Write regression tests first and demonstrate failures for discovery overhead, timeout shutdown/fail-fast, stale cache/worker races, execution safeguards and serialized dispatch (a queued discovery must not interrupt execution). Prefer injected fake workers and short test deadlines over real waits. Add a real Python worker integration check with a fake frontend that never replies, proving Python timeout and JS fallback without requiring a user notebook. Keep ordinary tool validation errors separate from transport failures.
3. Run `npm test`, relevant Python syntax/behavior checks, `npm run test:live` (without a paid model turn), and `npm run test:colab` (public blank notebook, no user files or execution). Run UI smoke if affected behavior requires it; it owns port 8766 so do not collide with the running bridge.
4. Delegate final diff review to `kit-reviewer`, focusing on concurrency, stale workers, cancellation, execution permissions and honest timeout outcomes. Address findings and rerun relevant checks.
5. Restart the local bridge after verifying it has no active user turn. Check health and pairing. Tell the user a new chat may be needed to pick up changed model instructions; do not erase chat history.

## Plan review
Initial `kit-plan-critic` verdict: REVISE. Added serialization/deadline ordering, explicit server status refresh, independent JS fallback and Python integration coverage. Public notebook timings will be reported only as smoke measurements, not as a speedup claim for the user's notebook.

Revised `kit-plan-critic` verdict: APPROVE. Final implementation `kit-reviewer` verdict: PASS.

## Verification results
- Before implementation: 6 of 8 new latency behavior tests failed as expected. The real worker timeout smoke also failed against the original worker because it returned an uncoded JS timeout rather than canceling the Python request.
- Final `npm test`: 15 passed; `git diff --check`: passed.
- `node scripts/smoke-timeout.mjs`: passed with a real Python worker, a 250 ms stalled-read budget, queued request rejection, and a second healthy fake frontend.
- `npm run test:live`: passed for actual MCP worker + simulated frontend, real app-server login/model discovery; no model turn.
- `npm run test:colab`: passed for public blank Colab, three one-cell reads without outputs took 9, 55, 71 ms. This does not measure the user's notebook.
- `npm run test:ui -- --colab`: passed for installed Chromium extension, pairing, a real model turn, and public Colab cell read, with no cell execution.
- Both existing user sessions were idle and disconnected before stopping the old bridge for the UI test/update. No user notebook was edited or executed.
