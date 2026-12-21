# Claude làm nhà cung cấp thứ ba (T2)

## Hiện trạng
Chỉ có `codex` (mặc định) và `opencode`. Claude mới dùng gián tiếp qua OpenCode + API key. README ghi "Claude CLI chưa được tích hợp riêng".

## Thiết kế
Bridge chạy binary `claude` (Claude Code) nguyên bản mà người dùng đã cài và tự đăng nhập, ở chế độ headless `-p --input-format stream-json --output-format stream-json`. Không thêm dependency npm. Không dùng Agent SDK: điều khoản Anthropic yêu cầu app dựng trên SDK dùng API key, còn người dùng cuối được đăng nhập vào binary Claude Code nguyên bản. Bridge không đọc, lưu hay hiển thị token/email.

1. `bridge/notebook-mcp.mjs` (mới): tách từ `OpenCodeRuntime` phần MCP HTTP cục bộ (token riêng, `/mcp`, pendingTools, `rpc.reply/rejectRequest`, `notify`) thành class `NotebookMcpRuntime extends EventEmitter`. Thêm `_meta["anthropic/maxResultSizeChars"]=500000` vào tools/list; nếu không, kết quả > 50.000 ký tự bị CLI ghi ra file mà agent không đọc được.
2. `bridge/claude-runtime.mjs` (mới): `claudeCommand()` (CLAUDE_BINARY, macOS PATH cố định, Windows .exe native/npm) và `ClaudeRuntime extends NotebookMcpRuntime`.
   - Một tiến trình / chat, khởi động khi gửi tin đầu tiên, dùng lại giữa các lượt. Đổi model/effort thì khởi động lại với `--resume`.
   - Cô lập: `--setting-sources "" --strict-mcp-config --mcp-config <file 0600> --tools "" --allowedTools mcp__notebook__colab_list_tools,mcp__notebook__colab_call_tool --permission-mode dontAsk --disable-slash-commands --no-chrome --system-prompt`. Token MCP không nằm trên argv (ps đọc được) mà trong file 0600 xóa sau khi init.
   - Env: xóa biến phiên Claude Code cha (CLAUDECODE, CLAUDE_CODE_SESSION_ID, ...ENTRYPOINT, ...MESSAGING_*...), giữ ANTHROPIC_*, CLAUDE_CONFIG_DIR, Bedrock/Vertex/Foundry. Đặt MCP_TOOL_TIMEOUT=600000 (mặc định HTTP 60 giây ngắn hơn giới hạn get_cells 90/execution 120), CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=0, MAX_MCP_OUTPUT_TOKENS=200000, tắt auto-memory/autoupdater/tool search.
   - Handshake `control_request initialize` trả về models + account. `model/list` và `account/read` dùng tiến trình ngắn hạn, gộp hai lời gọi song song thành một lần chạy, xong thì đóng.
   - thread/start sinh UUID → `--session-id`; thread/resume → `--resume`. Phiên không còn (CLI dọn sau cleanupPeriodDays hoặc lượt đầu chưa chạy) → tạo phiên mới và báo rõ là Claude không còn ngữ cảnh cũ.
   - Map sự kiện: stream_event text_delta → delta; assistant text → item/completed; compact → contextCompaction; result → turn/completed; assistant có `error` không hiển thị như câu trả lời; authentication_failed dừng ngay (CLI tự thử lại 10 lần).
   - interrupt → control_request interrupt; không xong trong 5 giây thì kill, lượt sau resume.
   - Mọi control_request từ CLI (xin quyền) bị từ chối. Ảnh → image block base64.
3. `bridge/runtime.mjs`: `openCodeRuntimes` → `chatRuntimes` dùng chung cho provider không phải codex; catalog theo provider; thêm `claude`.
4. `policy.mjs` nhãn instructions; `server.mjs` capability `providerList`; `executables.mjs`; `native-installation.mjs` giữ CLAUDE_BINARY.
5. UI: nút Claude, nhãn/hướng dẫn/lỗi đăng nhập theo bảng provider, gói tài khoản; vô hiệu nút nếu bridge cũ không có `claude` trong providerList.
6. Test giả lập CLI (`tests/helpers/fake-claude.mjs`, `tests/claude.test.mjs`), UI test, `scripts/smoke-claude.mjs` (CLI thật + Anthropic API giả trên localhost). README, privacy, terms-review.

## Vòng đời (chốt sau phản biện)
- Phiên mất: tạo lại bằng `--session-id` với CÙNG UUID, nên `session.threadId` không đổi.
- `thread/start` (kể cả sau `reset`) dừng tiến trình cũ và chờ thoát trước.
- ClaudeRuntime không bao giờ phát `exit`; tiến trình chết thì phát `turn/completed` failed, runtime và MCP server vẫn sống, lượt sau tự `--resume`.
- `turn/start` trả turn id ngay, spawn nằm trong `turnTask`; kiểm tra lại closed/interrupted sau mỗi await. Bấm Dừng khi đang khởi động có tác dụng.
- Lượt đã dừng thì tool call bị từ chối; token MCP đổi theo mỗi lần spawn; file cấu hình xóa trong `finally`.
- Kết quả > 500.000 ký tự: bridge trả lỗi yêu cầu đọc khoảng cell nhỏ hơn.
- Tiến trình rảnh 5 phút thì đóng, lượt sau resume.
- `apiKeyHelper`/`env` trong settings.json của người dùng không được nạp (do cô lập): ghi vào tài liệu.

## Tiêu chí nghiệm thu → kiểm chứng
- AC1 Codex vẫn mặc định, không khởi chạy claude khi chưa chọn → test.
- AC2 Model + effort lấy động từ CLI, tài khoản không lộ email → test, smoke.
- AC3 Stream đúng một lần; tool notebook đi qua MCP dùng chung chính sách; chạy cell bị chặn khi tắt công tắc → test, smoke.
- AC4 Đổi tab/restart bridge/đổi model/effort tiếp tục đúng phiên → test, smoke.
- AC5 Dừng lượt rồi gửi tiếp được; CLI chết giữa lượt được báo và gửi lại được → test, smoke.
- AC6 Chưa cài, chưa đăng nhập, phiên mất: báo tiếng Việt rõ, không treo → test.
- AC7 CLI không có tool built-in, không nạp CLAUDE.md/settings/MCP khác → smoke.
- AC8 Output 380 KB tới model nguyên vẹn → smoke.
- AC9 UI chọn Claude, gửi đúng provider; bridge cũ thì nút bị khóa → UI test.
- AC10 Toàn bộ test cũ vẫn xanh.

## Ngoài phạm vi
Chat theo thư mục dự án (vẫn chỉ Codex); hiển thị chi phí; đổi tên sản phẩm.
