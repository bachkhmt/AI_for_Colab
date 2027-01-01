# Nhà cung cấp AI

[Về README](../README.md)

Bấm nút tên model cạnh ô chat để chọn nhà cung cấp, model và mức effort. Danh sách model lấy trực tiếp từ công cụ trên máy bạn. Sau khi đăng nhập hoặc cập nhật công cụ, bấm **Tải lại model**.

Mỗi tab chat nhớ nhà cung cấp, model, effort và phiên hội thoại riêng. Đổi nhà cung cấp trong một chat đã có nội dung sẽ mở tab mới; tab cũ được giữ nguyên. Notebook mới mặc định dùng Codex.

Trong ví dụ dưới đây, dùng `npm.cmd` thay cho `npm` nếu bạn ở PowerShell.

## Codex

```sh
codex login
codex login status
```

Bridge chạy Codex app-server bằng tài khoản ChatGPT đã đăng nhập trong Codex CLI. Công cụ shell, plugin, app và MCP server riêng của bạn được tắt trong tiến trình này; file cấu hình gốc không bị sửa.

Cơ chế đăng nhập của app-server không dành cho dịch vụ thương mại hoặc hosted. Xem [tài liệu OpenAI](https://learn.chatgpt.com/docs/app-server#auth-endpoints) trước khi thay đổi mô hình sử dụng.

## Claude

Sidebar chạy Claude Code CLI mà bạn tự [cài](https://code.claude.com/docs/en/setup) và đăng nhập:

```sh
claude update
claude auth login
```

Dùng `claude auth login --console` cho tài khoản Claude Console, tính phí theo API. Đăng nhập trong ứng dụng Claude trên máy tính không thay cho bước này. Sau khi cài CLI, khởi động lại bridge bằng `npm run restart:bridge`.

- **Công cụ.** Claude chỉ có các công cụ của chat: hai công cụ notebook, thêm công cụ đọc dự án và lịch sử chuyển tiếp khi có. Công cụ có sẵn của Claude Code, MCP khác, plugin, hook, `CLAUDE.md` và bộ nhớ tự động không được nạp.
- **Thư mục chạy.** Chat gắn dự án chạy trong thư mục dự án; chat khác chạy trong `.state/workspace/claude/`. Cấu hình, hook và MCP của dự án vẫn không được nạp. Có thể [mở chat trong Claude desktop](usage.md#mở-chat-trong-claude-desktop).
- **Phiên.** Tiến trình rảnh 5 phút sẽ đóng và tự tiếp tục khi bạn nhắn tiếp. Claude Code xóa phiên cũ, mặc định sau 30 ngày; khi đó sidebar báo Claude bắt đầu ngữ cảnh mới.
- **Output lớn.** Mỗi lần gọi công cụ trả tối đa 500.000 ký tự. Vượt mức này, Claude được yêu cầu đọc khoảng cell nhỏ hơn.
- **Cấu hình.** `settings.json` cá nhân không được nạp, nên `apiKeyHelper` và `env` trong đó không có tác dụng. Các biến môi trường của bridge (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, Bedrock, Vertex, Foundry) vẫn được dùng. Bridge do Chrome tự mở không nhận biến đặt trong shell profile.

Bridge không đọc, lưu hay chuyển tiếp thông tin đăng nhập Claude. Mỗi người dùng tài khoản của chính mình theo [quy định của Anthropic](https://code.claude.com/docs/en/legal-and-compliance).

## OpenCode

```sh
npm install -g @opencode/cli
opencode auth login
opencode --version
```

Cần OpenCode CLI v2. Gói cũ `opencode-ai` là v1 và không đọc được dữ liệu đã nâng cấp; nếu đã cài, chạy `npm uninstall -g opencode-ai` trước. [Kết nối provider trong OpenCode](https://dev.opencode.ai/v2/docs/cli/providers)

Sidebar dùng model và thông tin đăng nhập có sẵn trong OpenCode, không cần nhập API key vào tiện ích. Mỗi chat có một server cục bộ và token riêng, chỉ khởi động khi cần. OpenCode chỉ được phép gọi công cụ của chat; cấu hình toàn cục không bị sửa.

Dùng Claude qua OpenCode thì cần Anthropic API key hoặc dịch vụ cloud được hỗ trợ, không dùng đăng nhập thuê bao Claude Pro/Max. Không dùng plugin chuyển tiếp cookie hoặc token từ ứng dụng khác. [Provider của OpenCode](https://opencode.ai/docs/providers/#anthropic) · [Quy định xác thực của Anthropic](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use)

## Antigravity

Chạy bằng [Google Antigravity SDK](https://github.com/google-antigravity/antigravity-sdk-python). Đặt thông tin xác thực trong môi trường chạy bridge:

| Cách xác thực | Biến |
| --- | --- |
| Gemini API | `GEMINI_API_KEY` hoặc `ANTIGRAVITY_API_KEY` |
| Vertex AI | `GOOGLE_GENAI_USE_VERTEXAI=True`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`; chạy thêm `gcloud auth application-default login` |

Trên macOS, bridge do Chrome tự mở không đọc biến trong shell. Dừng nó bằng `node scripts/stop.mjs`, rồi chạy `npm start` từ Terminal đã đặt biến.

SDK được cài vào `.state/venv-antigravity` ở lần dùng đầu, mất vài chục giây. Có thể cài trước bằng `npm run setup -- --antigravity`. Phiên bản SDK được ghim trong [`bridge/python-env.mjs`](../bridge/python-env.mjs).

Thêm model bằng `ANTIGRAVITY_MODELS=model-a,model-b`. Mức effort tương ứng với thinking level, từ `minimal` đến `xhigh`. Đổi model hoặc effort giữa hai lượt sẽ khởi động lại worker nhưng giữ cùng phiên. Agent không có công cụ shell, file hoặc web; phiên hội thoại lưu trong `.state/workspace/antigravity/`.

## Tiếp tục chat bằng nhà cung cấp khác

Chờ lượt hiện tại xong hoặc bấm **Dừng**, mở nút chuyển tiếp ở đầu sidebar rồi chọn nhà cung cấp. Sidebar mở tab mới với bản sao hội thoại, yêu cầu chưa hoàn tất, nhật ký tiến độ và thư mục dự án. Sửa yêu cầu nếu cần rồi bấm **Gửi**. Tab gốc vẫn dùng lại được.

**Chat gọn** làm điều tương tự với cùng nhà cung cấp. Hãy dùng nó trước khi đổi model giữa một chat dài, vì model mới phải đọc lại cả chat từ đầu.

Những điều cần biết khi chuyển tiếp:

- Tin nhắn đầu tiên chỉ kèm bản tóm gọn, tối đa khoảng 12.000 ký tự. Bridge chọn lọc bằng code trên máy, không gọi thêm model. Khi cần chi tiết, trợ lý tra lịch sử đầy đủ bằng `handoff_search` và `handoff_read`.
- Ảnh đính kèm và suy luận nội bộ của model không chuyển được. Đính kèm lại ảnh nếu cần.
- Quyền chạy cell phải bật lại ở tab mới.
- Sidebar báo khi phần lịch sử cũ có thể thiếu.
- Chat dự án chuyển sang OpenCode vẫn đọc được thư mục dự án. Mở thư mục mới từ tab OpenCode thì dùng Codex.
