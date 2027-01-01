# Mở chat trong Claude desktop + chat dự án chạy ở thư mục dự án (T2)

## Hiện trạng đã kiểm chứng
- Bridge chạy `claude -p`, phiên có `entrypoint: sdk-cli`. Claude desktop (20.10192.1) ẩn nhãn này khỏi danh sách, nên đổi thư mục thôi chưa đủ.
- Chat Claude luôn chạy ở `.state/workspace/claude/<hash>`, kể cả khi có `projectDir`. Codex chạy chat dự án ở chính thư mục dự án.
- `claude --desktop --resume` cần terminal tương tác, bridge không gọi được. App nhận link `claude://resume?session=<uuid>`, không lọc theo entrypoint. App từ chối phiên đang có tiến trình giữ.
- CLI tìm phiên để resume theo thư mục nơi phiên bắt đầu.
- Chạy thử CLI 2.1.354 với đúng cờ của bridge trong repo mẫu: hook, `.mcp.json`, `CLAUDE.md`, git status đều không được nạp, không sinh file trong repo. Model biết thêm đường dẫn thư mục.

## Thiết kế
1. `claude-history.mjs`: `claudeSessionDirectory(directory, id)` trả thư mục nơi phiên có thật (kể cả realpath) hoặc null, chỉ đọc; lỗi quyền thì báo, không coi là thiếu.
2. `runtime.mjs`: chat có dự án luôn chạy ở `projectDir`. Phiên cũ còn ở thư mục riêng được CLI tách sang dự án ở tin tiếp theo (`--resume <file> --fork-session`); `threadId` đổi khi Claude bắt đầu trả lời. Không lưu thêm trạng thái. Dùng ở `ensureThread` (truyền `cwd`) và `handoffChat` (đọc lịch sử).
3. `claude-runtime.mjs`: `cwd` vẫn là thư mục riêng (file MCP chứa token, khóa chờ tiến trình cũ thoát, tiến trình catalog). `directory` là nơi chạy CLI, đặt khi start/resume. Thư mục mất thì báo đúng lỗi, không báo nhầm "chưa cài Claude".
4. `claude-desktop.mjs` (mới): mở link bằng `/usr/bin/open` (macOS) hoặc PowerShell `Start-Process` với link trong biến môi trường (Windows). Chỉ nhận UUID. Linux: không hỗ trợ.
5. `runtime.mjs` `openClaudeDesktop(session, checkBinding)`: chỉ provider Claude, không bận, file phiên phải tồn tại; giữ `switching` trong lúc làm để không có lượt gửi chen vào; đóng tiến trình rảnh rồi mới mở link.
6. `server.mjs`: method `claude/desktop` cùng kiểm tra binding như `project/open`; capability `claudeDesktop`.
7. Sidebar: nút trong thanh tab, chỉ hiện khi bridge hỗ trợ, tab là Claude và đã có câu trả lời của chính chat này. Khóa khi đang bận.
8. Tài liệu: providers, usage, privacy, troubleshooting.

## Tiêu chí nghiệm thu → kiểm chứng
- AC1 Chat dự án Claude mới chạy CLI ở `projectDir`; file MCP không nằm trong dự án → test.
- AC2 Chat cũ chuyển sang dự án kèm ngữ cảnh, bản gốc giữ nguyên, dừng sớm không mất gì → test + CLI thật.
- AC9 Phiên có tên theo notebook và tin đầu, không lộ trên dòng lệnh, giữ tên người dùng đặt → test + CLI thật.
- AC3 Chat không có dự án giữ nguyên thư mục riêng → test.
- AC4 Chuyển tiếp chat Claude dự án đọc được lịch sử ở đúng thư mục → test.
- AC5 Mở desktop: đóng tiến trình trước, đúng ID, tin nhắn sau tiếp tục đúng phiên; từ chối khi bận, khác provider, chưa có phiên → test.
- AC6 Lệnh mở không nhận ID lạ; lỗi mở app báo rõ → test.
- AC7 Nút hiện/ẩn/khóa đúng, gửi đúng chat, vừa khung 320 px sáng/tối → test UI + ảnh.
- AC8 Toàn bộ test cũ vẫn đạt.

## Rủi ro
- Link `claude://resume` không có trong tài liệu chính thức, có thể đổi theo phiên bản app.
- Nhắn cùng phiên ở hai nơi cùng lúc làm lịch sử rẽ nhánh: ghi chú ở nút và tài liệu.
