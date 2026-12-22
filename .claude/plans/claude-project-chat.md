# Chat Claude Code trong thư mục dự án (T2)

## Hiện trạng
Khung dự án chỉ dùng Codex: `listProjectChats` hỏi `thread/list` của Codex, `openProjectChat` gán cứng `provider: 'codex'`. Claude không có công cụ đọc file dự án.
Working tree đang có thay đổi chưa commit của người dùng (folder dialog, otherAccount, activity). Giữ nguyên, chỉ thêm vào.

## Dữ liệu thật đã đo (187 phiên trong ~/.claude/projects)
- Thư mục = cwd thay mọi ký tự ngoài `[a-zA-Z0-9]` bằng `-` (mã hóa mất thông tin, nên phải đối chiếu `cwd` trong file). `cwd` đầu tiên của phiên khớp thư mục ở 182/187; các `cwd` sau có thể đổi. `cwd` đầu tiên luôn nằm trong vài dòng đầu.
- File lớn nhất 121 MB: không đọc toàn bộ.
- `custom-title` được ghi lại nhiều lần, có ở cuối file.
- Mỗi block là một dòng `assistant` riêng, có `stop_reason`: text kèm `tool_use` là lời dẫn, `end_turn` là câu trả lời.
- Dòng nối bằng `parentUuid` (qua mốc compact là `logicalParentUuid`); nhánh bị rewind vẫn nằm trong file. 6/187 phiên có dòng cha nằm SAU dòng con, nên không thể chỉ đi lùi tuần tự.
- `user` không phải lúc nào cũng là người: `toolUseResult`, `isMeta`, `isCompactSummary`, `origin.kind` = task-notification/peer/plugin; prompt có thể chứa khối `<system-reminder>`.

## Thiết kế
1. `bridge/claude-history.mjs` (mới), chỉ đọc, không chạy CLI, không thêm dependency:
   - Gốc: `CLAUDE_CONFIG_DIR` hoặc `~/.claude`, thêm `/projects`. Tên > 200 ký tự: CLI cắt 200 ký tự + hash, nên tìm thư mục theo tiền tố.
   - `listClaudeChats(directory)`: file `<uuid>.jsonl` thường (không symlink), mới nhất trước theo mtime; đọc 64 KB đầu + 64 KB cuối; giữ phiên có `cwd` đầu tiên === directory và entrypoint không phải `sdk-*` (như `/resume`); tối đa 24. Tiêu đề: custom-title cuối → ai-title/summary → prompt người dùng đầu tiên → "Chat Claude".
   - `readClaudeTranscript(directory, id)`: id phải là UUID, kiểm tra lại cwd; đọc lùi từng 1 MB, tối đa 32 MB; dựng map uuid, đi từ lá cuối theo cha; cha chưa có thì đọc thêm. Bỏ sidechain. Lượt = prompt người dùng + text sau lần gọi công cụ cuối; lượt chưa có câu trả lời (đang chạy, bị ngắt) thì bỏ. Bỏ lỗi API, tool output, thinking, ảnh, system-reminder. Giới hạn như Codex: 12 lượt, 48 tin, 48.000 ký tự, 12.000 ký tự/tin.
2. `bridge/runtime.mjs`
   - Provider dự án = `claude` nếu tab đang là Claude, còn lại `codex` (OpenCode giữ hành vi cũ).
   - list/open theo provider đó; nhánh Claude không gọi Codex.
   - Chat dự án Claude đã ẩn: lưu `projectDir` trong mục hidden (chỉ Claude) để liệt kê và mở lại đúng tab, vì phiên của chúng nằm ở cwd riêng của bridge nên không xuất hiện trong thư mục dự án.
   - `runtime()`: chat Claude có projectDir thì truyền `tools: [...dynamicTools(), ...projectTools]` và instructions có phần dự án.
   - `ensureThread`: kiểm tra projectDir cho Claude; truyền `importedContext` (JSON của tin `imported`) cho cả start lẫn resume.
3. `notebook-mcp.mjs`/`claude-runtime.mjs`: `this.tools` thay cho `dynamicTools()` cố định trong tools/list, tools/call, `--allowedTools`. OpenCode vẫn mặc định 2 công cụ. `importedContext` được ghép làm text block đầu tiên của tin nhắn đầu, CHỈ khi phiên CLI chạy bằng `--session-id` (phiên mới, kể cả tạo lại khi phiên mất), không lặp khi resume.
   cwd của tiến trình Claude vẫn là workspace riêng, nên không nạp settings/hook/MCP của dự án.
4. `policy.mjs`: hướng dẫn dự án cho Claude nhắc CLAUDE.md hoặc AGENTS.md.
5. `server.mjs`: capability `projectProviders: ['codex','claude']`. Bridge cũ không có → giao diện coi là chỉ Codex.
6. Giao diện: chữ theo provider dự án hiện tại (tooltip, trợ giúp, trạng thái, activity). Đổi provider thì xóa danh sách cũ. Theo yêu cầu người dùng: ghi chú đứng ĐẦU nhãn (`Đã ẩn · …`, `Đang mở ở Chat 2 · …`) và bỏ nhãn "tài khoản khác"; vẫn giữ dòng cảnh báo khi chọn chat đó vì nó nói rõ dữ liệu sẽ gửi bằng tài khoản nào.
7. README, docs/privacy.md.

## Tiêu chí nghiệm thu → kiểm chứng
- AC1 Tab Claude: liệt kê đúng phiên của thư mục, mới nhất trước, đúng tiêu đề; loại thư mục trùng mã hóa (`a-b` và `a/b`), sdk, symlink, file hỏng; không gọi Codex → test.
- AC2 Mở phiên: chỉ prompt và câu trả lời cuối của lượt hoàn tất trên nhánh hiện tại; đúng cả khi cha nằm sau con và khi vượt 1 chunk; id lạ/đường dẫn bị từ chối; file gốc không đổi → test.
- AC3 Ngữ cảnh chép được gửi đúng một lần ở tin đầu, còn sau restart bridge trước tin đầu; không lặp khi resume → test.
- AC4 Claude đọc được file dự án qua MCP với các chặn hiện có; chat Claude không có dự án vẫn chỉ 2 công cụ → test.
- AC5 Codex/OpenCode không đổi hành vi → test hiện có.
- AC6 Chat dự án Claude đã ẩn được liệt kê và mở lại đúng tab → test.
- AC7 Giao diện đúng chữ theo provider, ghi chú đứng đầu, không còn nhãn "tài khoản khác" → test UI.
- AC8 Chạy trên dữ liệu thật của máy (chỉ in số lượng) → kiểm tra thủ công.

## Rủi ro
Định dạng jsonl là nội bộ của Claude Code, có thể đổi. Dòng lạ thì bỏ qua; không đọc được tin nào thì báo lỗi rõ, không tạo tab.
