# Multiple persistent chat tabs per notebook

## Scope and acceptance
The user wants several chat tabs in the same notebook, retaining old conversations and starting a fresh model context in each new tab. Keep Chrome Side Panel and the current visual layout. No automatic prompt replay, notebook edits, execution, deletion, or model turns.

1. A tab row below the notebook header shows existing chats and the active chat. The existing top + creates a new empty chat rather than clearing the old one. Selecting a tab restores its messages, model/effort and independent draft/files. Active selection and histories survive bridge restart and sidebar reload.
2. Existing single-chat data becomes Chat 1 without losing messages/thread IDs. Keep the v2 metadata/history format readable; add optional active chat ID and tab metadata. Active history remains in its existing notebook file. On a tab change, archive the outgoing chat in a separate notebook-scoped hashed path, then commit the selected/new chat to the active notebook file. Do not rewrite all inactive histories on each streamed response/save. Legacy backups remain untouched.
3. Exactly one active chat/turn per notebook. Create/switch is rejected while busy, preparing input, connecting, loading or switching. Tabs share the notebook MCP worker; switching does not disconnect/reconnect it. Execution permission is reset off on each switch. This version does not run chats concurrently within one notebook.
4. Tab changes serialize with saves, are notebook-scoped and validate target membership. Preserve the outgoing archive before committing a new active chat; failed writes leave the current chat usable and its history recoverable. If history replacement succeeds but index writing fails, restore the old active file and fingerprint before reporting failure. If even rollback fails, the active file is authoritative on restart and the outgoing archive still preserves the old conversation; test recovery at both interruption points. Reject stale chat-scoped send/history/work/status/control requests. Late events for an inactive thread cannot alter the selected chat.
5. Keep 300 messages per chat, 50-message paging, existing lazy notebook loading/LRU, bounded WebSocket streaming, attachment limits and permissions. The tab strip scrolls horizontally on narrow panels and supports keyboard navigation with named accessible tabs.
6. Keep automatic names Chat 1, Chat 2, etc. No deletion/renaming UI in this change. Other notebook chats remain isolated.

## Design
- Preserve the notebook session and worker objects. Store one active conversation on that session, plus small `chatTabs`, `chatId`, `nextChatNumber` metadata. Archive only conversation fields (messages/thread/model/effort), never runtime worker/owner/execution state.
- Extend SessionStore with serialized writes and notebook-scoped chat archive read/write. A tab transaction first waits for existing saves, archives the outgoing chat, commits an immutable candidate, and only then updates/publishes the live session. Saves omit a session while its transaction is changing; a targeted save waits for that transaction. Store writes serialize index updates across notebooks. On failure roll back the active file, retaining the outgoing archive. Test a restart if rollback itself fails.
- Bind/open waits for an ongoing tab transaction; server guards other session operations during it. Add `chat/new` and `chat/select`; retain legacy reset for compatibility, but stop exposing destructive reset through the + UI. Responses/events include `chatId`.
- Include transactions in server global busy checks, LRU pinning and service close/flush waits. Concurrent requests from two sidebars for the same notebook cannot run two transactions: reject the second while switching, then publish the committed active selection to both.
- Add `chatTabs` capability negotiation. Legacy unscoped mutation/reset requests are rejected once multiple chats exist. Updated clients send `chatId` and an increasing in-memory `chatGeneration` with every scoped request; responses and full/delta events preserve both fields. Generation protects stale A→B→A responses, not just comparisons of chat/thread IDs.
- UI keys drafts/renders by notebook + chat, invalidates pending history/status/work operations on selection, and disables changes while a turn or connection is running.

## Files
- `bridge/session-store.mjs`, `bridge/runtime.mjs`, `bridge/server.mjs`, `bridge/work-stream.mjs`
- `extension/sidepanel.html`, `extension/sidepanel.css`, `extension/sidepanel.js`, `extension/bridge-client.js`
- Focused service/store/server/UI regression tests; adjust existing mocks for the new + behavior.
- README usage notes.

## Verification
- Delegate plan review to kit-plan-critic before implementation, then final diff review to kit-reviewer with data integrity/concurrency focus.
- Write behavior tests before code: legacy preservation, create/switch/restart, separate model context, unknown/foreign IDs, switching during busy/preparing/connect, failure recovery and no replay, shared worker, stale send/history/events, independent drafts, keyboard tab selection and 320/390/600px layout.
- Run npm test. The current baseline has 80 passing, one platform-specific undo test failure (`Control+Z` on macOS) and one Windows-only skip; correct that test's platform shortcut when updating the same UI tests.
- Run sidebar/storage benchmarks to verify active saves do not scale with inactive chat history. Run targeted real bridge and Chromium UI integration. Existing public Colab smoke may validate that MCP still reads, without executing cells or editing a user notebook.
- Restart the bridge only after confirming no active user work; verify health. User reloads the extension. Do not commit/push unless requested.

## Plan review
Initial kit-plan-critic verdict REVISE: transaction lifecycle/shutdown, post-history index failure, legacy destructive clients, A→B→A generations, work delta envelope and concurrent sidebars. All have explicit handling and regression coverage above.

Revised plan verdict APPROVE. Initial final review found two P1 cases: an interrupted model turn could leave a tool in flight, and a bridge restart resets generation while the sidebar keeps the old counter. Both were reproduced by failing tests, fixed with tool lifecycle pinning/scoped dispatch and connection-scoped generation baselines, and reviewed again: PASS.

## Verification results
- Eight service/store behavior tests failed before implementation. Both reviewer-found P1 regression tests also failed before the fixes.
- `npm test`: 96 tests, 95 passed, one Windows-only registry test skipped on macOS, no failures. The pre-existing undo test now uses the platform's actual keyboard shortcuts.
- `npm run test:ui -- --colab`: passed with the installed Chromium extension, real Codex response, and a read of a public blank Colab notebook. Created Chat 2, restored Chat 1, and reloaded the sidebar; both tabs and the original messages were retained. No notebook cell was run or edited.
- Sidebar benchmark: 200 events, 169,987 bytes, zero replaced work rows, one completed code highlight. Storage stress: 2,020 opens, p95 1.06 ms, five idle histories retained. First legacy metadata upgrade adds one small index write; the active-tab write regression test proves that subsequent active-message saves do not rewrite archived chat files.
- Existing user sessions were all idle before stopping the old bridge for integration testing. Their stored chat history was not reset.
