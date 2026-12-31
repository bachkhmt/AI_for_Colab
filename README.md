<div align="center">
  <img src="extension/icons/icon-128.png" width="72" alt="">
  <h1>Colab-Buddy</h1>
  <p>Trợ lý AI trong thanh bên của Chrome, đọc và sửa notebook Google Colab đang mở.</p>
  <p>
    <a href="#bắt-đầu-nhanh">Bắt đầu nhanh</a> ·
    <a href="docs/usage.md">Hướng dẫn sử dụng</a> ·
    <a href="docs/privacy.md">Dữ liệu và quyền riêng tư</a> ·
    <a href="docs/troubleshooting.md">Xử lý lỗi</a>
  </p>
  <img src="docs/images/sidebar.png" width="340" alt="Sidebar Colab-Buddy: trợ lý đọc cell 0–9 rồi trả lời bằng code pandas và bảng thống kê">
  <p><sub>Giao diện chat với dữ liệu mẫu.</sub></p>
</div>

Colab-Buddy gồm một tiện ích Chrome và một chương trình nền (bridge) chạy trên máy bạn. Bridge dùng công cụ AI bạn đã cài và đăng nhập: Codex, Claude Code, OpenCode hoặc Antigravity. Dự án không có máy chủ riêng và không yêu cầu tạo thêm tài khoản.

## Tính năng

- **Làm việc trên notebook đang mở.** Trợ lý đọc, thêm, sửa, xóa và di chuyển cell, kể cả khi runtime chưa bật.
- **Bạn quyết định khi nào code được chạy.** Công tắc "Cho phép chạy cell" mặc định tắt, và tắt lại mỗi khi đổi tab chat.
- **Bốn nhà cung cấp.** Chuyển một cuộc chat đang dở sang nhà cung cấp khác mà vẫn giữ ngữ cảnh.
- **Nhiều tab chat cho mỗi notebook.** Lịch sử, model và mức effort được lưu riêng cho từng tab trên máy bạn.
- **Gắn thư mục dự án.** Trợ lý đọc file văn bản trong thư mục bạn chọn, ở chế độ chỉ đọc.
- **Đính kèm và giọng nói.** Nhận ảnh, PDF, DOCX, CSV, notebook, ZIP và mã nguồn; nhập tin nhắn bằng giọng nói tiếng Việt.

## Bắt đầu nhanh

### Yêu cầu

- macOS hoặc Windows, Google Chrome 116 trở lên
- [Node.js](https://nodejs.org/en/download) 22.13 trở lên và Git
- [uv](https://docs.astral.sh/uv/), dùng để tự tải Python 3.13 hoặc 3.14 nếu máy chưa có
- Một nhà cung cấp AI. Mặc định là Codex CLI; xem [các lựa chọn khác](docs/providers.md)

Lần đầu cài trên Windows, xem [hướng dẫn từng bước](docs/installation.md#windows).

### 1. Cài bridge

```sh
git clone https://github.com/bachkhmt/AI_for_Colab.git
cd AI_for_Colab
npm ci
npm run setup
codex login
npm start
```

Trong PowerShell, dùng `npm.cmd` thay cho `npm`. Giữ cửa sổ này mở khi thấy dòng `Colab Codex Sidebar ready`.

### 2. Nạp tiện ích

1. Mở `chrome://extensions` và bật **Developer mode**.
2. Bấm **Load unpacked**, chọn thư mục `extension` trong dự án.

### 3. Hỏi thử

1. Mở một notebook trên [Colab](https://colab.research.google.com), rồi bấm biểu tượng Colab-Buddy trên thanh công cụ Chrome.
2. Bấm **Kết nối notebook**. Nếu Colab hỏi, chọn **Connect**; nếu Chrome hỏi quyền mạng cục bộ, chọn **Allow**.
3. Gửi: "Đọc notebook này và tóm tắt các cell. Đừng sửa hoặc chạy cell nào."

Để Chrome tự mở bridge cùng sidebar, chạy `npm run install:autostart` một lần rồi tải lại tiện ích. Xem [tự khởi động](docs/installation.md#tự-khởi-động-bridge).

## Nhà cung cấp

| | Cần có | Tài khoản |
| --- | --- | --- |
| **Codex** (mặc định) | Codex CLI | Đăng nhập ChatGPT bằng `codex login` |
| **Claude** | Claude Code CLI | `claude auth login`, hoặc biến môi trường API/cloud |
| **OpenCode** | `@opencode/cli` v2 | Các provider đã kết nối trong OpenCode |
| **Antigravity** | uv; SDK được tải ở lần dùng đầu | Khóa Gemini API hoặc Vertex AI |

Chọn nhà cung cấp bằng nút tên model cạnh ô chat. Cách cài và giới hạn của từng loại nằm trong [docs/providers.md](docs/providers.md).

## Cách hoạt động

```mermaid
flowchart LR
  subgraph chrome ["Chrome"]
    panel["Sidebar"]
    colab["Tab Colab"]
  end
  subgraph local ["Máy của bạn"]
    bridge["Bridge<br>127.0.0.1:8766"]
    agent["Codex · Claude Code<br>OpenCode · Antigravity"]
    mcp["Google Colab MCP"]
  end
  panel <-->|"WebSocket, khóa ghép cặp"| bridge
  bridge <-->|chat và gọi công cụ| agent
  bridge -->|kiểm tra quyền| mcp
  mcp <-->|MCP| colab
  agent <-->|HTTPS| model["Nhà cung cấp model"]
```

Mọi lệnh gọi công cụ notebook đều đi qua bridge, dù bạn dùng nhà cung cấp nào. Bridge kiểm tra đúng notebook, đúng lượt chat và quyền chạy cell trước khi chuyển lệnh tới [Google Colab MCP](https://github.com/googlecolab/colab-mcp).

## Bảo mật và dữ liệu

Nội dung cell được đọc, output, tin nhắn, file đính kèm và file dự án mà trợ lý mở sẽ được gửi tới nhà cung cấp model bạn chọn. Lịch sử chat được lưu trên máy bạn, trong `.state/`.

- Bridge chỉ nghe trên `127.0.0.1` và yêu cầu khóa ghép cặp riêng của từng bản cài.
- Trợ lý không được cấp công cụ chạy lệnh trên máy bạn. MCP server và plugin bạn cài riêng cho Codex và Claude Code cũng không được nạp.
- File chuyên chứa thông tin đăng nhập (như `.env`, `kaggle.json`, khóa SSH) bị từ chối đọc. Token và mật khẩu nhận ra được trong file khác được che trước khi gửi.

Có hai giới hạn cần biết. Bộ lọc không nhận ra được mọi bí mật, và trợ lý có thể sửa cell khi công tắc chạy cell đang tắt. Đừng gắn thư mục nhạy cảm khi làm việc với notebook của người lạ. Chi tiết nằm trong [docs/privacy.md](docs/privacy.md).

Không chia sẻ thư mục `.state/` và file `extension/local-config.js`: chúng chứa lịch sử chat và khóa ghép cặp.

## Tài liệu

| Trang | Nội dung |
| --- | --- |
| [Cài đặt](docs/installation.md) | macOS, Windows, tự khởi động, cập nhật, gỡ |
| [Nhà cung cấp](docs/providers.md) | Codex, Claude, OpenCode, Antigravity; chuyển tiếp chat |
| [Sử dụng](docs/usage.md) | Tab chat, quyền chạy cell, đính kèm, thư mục dự án, giới hạn |
| [Xử lý lỗi](docs/troubleshooting.md) | Các thông báo thường gặp |
| [Dữ liệu](docs/privacy.md) | Dữ liệu đi đâu, lưu ở đâu, cách xóa |
| [Điều khoản](docs/terms-review.md) | Giới hạn sử dụng của Colab và các nhà cung cấp |
| [Phát triển](docs/development.md) | Cấu trúc mã, kiểm thử, benchmark, đóng gói |

## Phát triển

```sh
npm ci
npx playwright install chromium
npm test
```

Bộ test dùng notebook và model giả lập, không cần tài khoản AI. Xem [docs/development.md](docs/development.md) trước khi thêm nhà cung cấp hoặc chạy các bài thử với dịch vụ thật.

## Phạm vi sử dụng

Colab-Buddy là dự án độc lập, không do Google, OpenAI hoặc Anthropic phát hành hay bảo chứng. Bản này dành cho cá nhân dùng trên máy và tài khoản của chính mình. Đừng dùng bridge để chia sẻ hoặc bán lại quyền truy cập AI hay runtime Colab. Bạn vẫn phải tuân thủ [điều khoản của Colab](docs/terms-review.md) và của nhà cung cấp đã chọn.

## Giấy phép

Dự án chưa công bố giấy phép mã nguồn mở. Thành phần bên thứ ba được liệt kê trong [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
