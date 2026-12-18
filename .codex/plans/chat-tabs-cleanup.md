# Chat tab hygiene, hide tab, project open flow, audit fixes

## Root cause (verified in .state for REBUILD_DATASET020_RAS notebook)
- 6 tabs, 4 empty: every create path (`+`, "Chat mới trong dự án", import, provider switch on a project tab) appends a tab even when the current tab is blank.
- `project/list` returns Codex threads by cwd, including threads the sidebar itself created for its own project tabs. "Tiếp tục với chat này" then copies that thread into ANOTHER new tab instead of returning to the tab already bound to it -> 2 tabs for one conversation.
- A Codex CLI/Desktop thread cannot be resumed with notebook tools: app-server 0.171 accepts `dynamicTools` only on `thread/start` (not resume/fork; checked with `generate-json-schema --experimental`). Copying recent context stays the only option for those.

## Acceptance criteria
1. Creating a chat (any path) while the active tab is blank (no messages, no threadId) replaces that tab in place (same position + title, fresh chat id); no extra tab. `+` is disabled while the active tab is blank.
2. Project panel: one path input, Codex chats listed automatically after a valid path is entered, one select (first option "Chat mới", then chats; chats already bound to a sidebar tab are labelled with that tab), one "Mở" button. Removed buttons: project-new, project-list, project-import.
3. Opening a chat bound to a visible tab selects that tab; bound to a hidden tab restores and selects it; otherwise copies recent context (current tab if blank, else new tab). Never resumes a foreign thread.
4. `chat/close` hides a tab from the extension only: chat archive file and Codex thread are untouched; hidden tabs are kept in metadata (`hiddenChatTabs` with threadId) so project open can restore them. Closing the active tab switches to its neighbour; closing the only tab leaves one fresh blank tab. Blocked while busy, like switching.
5. Audit fixes: package ships the whole `bridge/` directory; project reads refuse secret files (.env*, keys, .ssh/.aws/...) except .env.example/.sample/.template; `readProjectTool` rejects unknown tool names; macOS OpenCode fixture test no longer depends on host binaries.
6. Generated clutter removed: test-results/, .state/uv-cache (unused on macOS), root .DS_Store; dist regenerated.

## Verification
- Targeted node tests for each criterion + full `npm test` once; `npm run package` and archive check.
- Manual GUI test in Space bach-macos per user rules (tab reuse, project open flows, hide/restore, invalid path), report in ~/Cua Volume/reports/.
