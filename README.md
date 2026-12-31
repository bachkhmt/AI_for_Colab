<div align="center">
  <img src="extension/icons/icon-128.png" width="72" alt="">
  <h1>Colab-Buddy</h1>
  <p><strong>Trợ lý AI làm việc trực tiếp trên notebook Google Colab, bằng tài khoản AI bạn đang có.</strong></p>
  <p>
    <a href="#bắt-đầu-nhanh">Bắt đầu nhanh</a> ·
    <a href="docs/usage.md">Hướng dẫn sử dụng</a> ·
    <a href="#bảo-mật-và-quyền-riêng-tư">Bảo mật</a> ·
    <a href="#hỗ-trợ">Hỗ trợ</a>
  </p>
  <img src="docs/images/colab-buddy.png" width="860" alt="Notebook Colab có tiêu đề, công thức và code về phân phối chuẩn; bên phải là sidebar Colab-Buddy liệt kê các bước trợ lý đã làm và tóm tắt kết quả">
</div>

## Tổng quan

Khi dùng AI với Colab, bạn thường phải chép code ra cửa sổ chat rồi dán kết quả trở lại, và trợ lý không thấy phần còn lại của notebook. Colab-Buddy đưa trợ lý vào thanh bên của Chrome, ngay cạnh notebook. Trợ lý tự đọc các cell cần thiết, sửa đúng chỗ và ghi lại từng bước đã làm để bạn kiểm tra.

Phần mềm chạy trên máy bạn và dùng Codex, Claude Code, OpenCode hoặc Antigravity với tài khoản bạn đã có. Dự án không vận hành máy chủ trung gian và không cần đăng ký thêm tài khoản. Chi phí AI tính theo gói của bạn với nhà cung cấp.

## Lợi ích chính

| Nhu cầu | Colab-Buddy đáp ứng |
| --- | --- |
| Bớt chép và dán giữa notebook và chat | Đọc, thêm, sửa, xóa và di chuyển cell ngay trên notebook đang mở, kể cả khi runtime chưa bật |
| Kiểm soát việc chạy code | Quyền chạy cell mặc định tắt và tắt lại mỗi khi đổi tab chat |
| Biết trợ lý đã làm gì | Nhật ký từng thao tác, kèm trạng thái và thời gian |
| Không phụ thuộc một nhà cung cấp | Bốn lựa chọn AI; chuyển chat đang dở sang nhà cung cấp khác cùng bản tóm tắt ngữ cảnh |
| Làm nhiều việc trên một notebook | Nhiều tab chat, mỗi tab có lịch sử, model và mức effort riêng |

## Tình huống sử dụng

- **Phân tích dữ liệu:** tóm tắt notebook, thêm bước làm sạch dữ liệu và biểu đồ.
- **Tìm lỗi:** đọc cell cùng output, giải thích lỗi và đề xuất cách sửa.
- **Học tập và giảng dạy:** diễn giải từng bước, soạn cell có công thức LaTeX và code minh họa.
- **Tiếp nối dự án:** gắn thư mục mã nguồn để trợ lý đối chiếu với notebook, ở chế độ chỉ đọc.

Ngoài ra, bạn có thể đính kèm ảnh, PDF, DOCX, CSV, notebook và mã nguồn, hoặc nhập tin nhắn bằng giọng nói tiếng Việt.

## Bắt đầu nhanh

### Yêu cầu

- macOS hoặc Windows, Google Chrome 116 trở lên
- [Node.js](https://nodejs.org/en/download) 22.13 trở lên và Git
- [uv](https://docs.astral.sh/uv/), dùng để tự tải Python 3.13 hoặc 3.14 nếu máy chưa có
- Một nhà cung cấp AI. Mặc định là Codex CLI; xem [các lựa chọn khác](docs/providers.md)

Lần đầu cài trên Windows, xem [hướng dẫn từng bước](docs/installation.md#windows).

### 1. Cài bridge

Bridge là chương trình nền nối Chrome với công cụ AI trên máy bạn.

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

## Nhà cung cấp AI

| | Cần có | Tài khoản |
| --- | --- | --- |
| **Codex** (mặc định) | Codex CLI | Đăng nhập ChatGPT bằng `codex login` |
| **Claude** | Claude Code CLI | `claude auth login`, hoặc biến môi trường API/cloud |
| **OpenCode** | `@opencode/cli` v2 | Các provider đã kết nối trong OpenCode |
| **Antigravity** | uv; SDK được tải ở lần dùng đầu | Khóa Gemini API hoặc Vertex AI |

Chọn nhà cung cấp bằng nút tên model cạnh ô chat. Cách cài và giới hạn của từng loại nằm trong [docs/providers.md](docs/providers.md).

## Kiến trúc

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

## Bảo mật và quyền riêng tư

| Kiểm soát | Cách thực hiện |
| --- | --- |
| Truy cập cục bộ | Bridge chỉ nghe trên `127.0.0.1` và yêu cầu khóa ghép cặp riêng của từng bản cài |
| Quyền tối thiểu | Trợ lý không có công cụ chạy lệnh trên máy bạn; thư mục dự án chỉ đọc |
| Cô lập cấu hình | MCP server và plugin bạn cài riêng cho Codex và Claude Code không được nạp |
| Bảo vệ bí mật | Từ chối file chứa thông tin đăng nhập như `.env`, `kaggle.json`, khóa SSH; che token và mật khẩu nhận ra được trong file dự án |
| Lưu trữ | Lịch sử chat nằm trên máy bạn, trong `.state/` |

**Dữ liệu gửi ra ngoài:** nội dung cell được đọc, output, tin nhắn, file đính kèm và file dự án mà trợ lý mở được gửi tới nhà cung cấp model bạn chọn. Nhập bằng giọng nói gửi âm thanh tới dịch vụ của Google.

**Giới hạn cần biết:** bộ lọc không nhận ra được mọi bí mật, và trợ lý có thể sửa cell khi công tắc chạy cell đang tắt. Đừng gắn thư mục nhạy cảm khi làm việc với notebook của người lạ. Không chia sẻ thư mục `.state/` và file `extension/local-config.js`.

Chi tiết về luồng dữ liệu, nơi lưu và cách xóa: [docs/privacy.md](docs/privacy.md).

## Trạng thái và phạm vi

| Mục | Hiện tại |
| --- | --- |
| Phiên bản | 0.1.0 |
| Hệ điều hành | macOS, Windows |
| Trình duyệt | Chrome 116 trở lên |
| Phân phối | Cài từ mã nguồn; chưa có trên Chrome Web Store |
| Đối tượng | Cá nhân dùng trên máy và tài khoản của chính mình |

Khi nhiều người dùng chung một notebook, mỗi người cài và đăng nhập trên máy của mình. Không dùng bridge để chia sẻ hoặc bán lại quyền truy cập AI hay runtime Colab. Bạn vẫn phải tuân thủ [điều khoản của Colab](docs/terms-review.md) và của nhà cung cấp đã chọn.

Colab-Buddy là dự án độc lập, không do Google, OpenAI hoặc Anthropic phát hành hay bảo chứng.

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

## Hỗ trợ

Xem [xử lý lỗi](docs/troubleshooting.md) trước. Nếu chưa giải quyết được, mở [GitHub Issue](https://github.com/bachkhmt/AI_for_Colab/issues) kèm hệ điều hành, phiên bản Chrome, nhà cung cấp AI và các bước tái hiện. Không đăng token, nội dung `.state/` hoặc dữ liệu riêng trong Issue.

## Đóng góp

```sh
npm ci
npx playwright install chromium
npm test
```

Bộ test dùng notebook và model giả lập, không cần tài khoản AI. Với thay đổi lớn, hãy mở Issue để trao đổi trước. Xem [docs/development.md](docs/development.md).

## Giấy phép

Dự án chưa công bố giấy phép mã nguồn mở. Thành phần bên thứ ba được liệt kê trong [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
