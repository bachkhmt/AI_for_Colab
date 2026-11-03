# Codex for Colab

Chat với Codex trong sidebar Chrome, ngay cạnh notebook Google Colab. Bridge chạy trên máy bạn và dùng tài khoản đã đăng nhập bằng `codex login`. Không cần dán khóa OpenAI vào trình duyệt.

## Dùng trên máy này

1. Mở [Start Codex Sidebar.cmd](Start%20Codex%20Sidebar.cmd) và để cửa sổ bridge chạy. Trên máy này, phần cài đặt đã được thực hiện. Nếu cần chạy từ PowerShell trong thư mục dự án, dùng `npm start`.
2. Trong Chrome, mở `chrome://extensions/`, bật **Developer mode / Chế độ dành cho nhà phát triển**, chọn **Load unpacked / Tải tiện ích đã giải nén**, rồi chọn thư mục **`extension`** của dự án. Chỉ cần làm bước này lần đầu hoặc khi chuyển thư mục.
3. Mở notebook Colab. Bấm **Codex for Colab** trong menu Tiện ích (mảnh ghép), hoặc ghim biểu tượng vào thanh Chrome để mở nhanh.
4. Bấm **Kết nối notebook** trong sidebar. Colab tải lại tab đó để bắt tay với bridge. Nếu Colab hiện hộp **Connect to a local Colab MCP server**, chọn **Connect**. Nếu Chrome hỏi quyền truy cập mạng cục bộ, cho phép Colab kết nối.
5. Thử: **“Đọc notebook này và tóm tắt các cell. Chưa chạy cell nào.”**

Chat, model và lịch sử được giữ riêng theo URL notebook. Mặc định **Cho phép chạy cell** tắt; bật khi muốn Codex chạy code. **Dừng** ngắt lượt Codex; nếu một cell đã bắt đầu chạy trên Colab, dùng nút dừng trong Colab để ngắt cell. **＋** bắt đầu một chat mới cho notebook hiện tại. Dừng bridge bằng `Ctrl+C` trong cửa sổ đã mở, hoặc chạy `Stop Codex Sidebar.cmd`.

Bấm nút **+** trong ô chat để chọn file, kéo thả file vào ô chat hoặc dán ảnh. Bạn có thể gửi tối đa 5 file với tổng dung lượng 10 MB. Codex nhận ảnh PNG/JPG/WebP, phần văn bản của PDF/DOCX, CSV, JSON, notebook và các file mã nguồn thông dụng. Với ZIP, Codex nhận danh sách và trích đoạn từ một số file văn bản bên trong. File dài được đọc theo bản xem trước. Các file được gửi vào cuộc trò chuyện Codex, không được tải lên runtime Colab. Khi cập nhật từ bản cũ, khởi động lại bridge và chọn **Reload** cho extension.

## Thiết lập từ bản ZIP hoặc mã nguồn

Yêu cầu: Windows, Chrome 116+, Node.js 22.13 trở lên, Codex CLI đã đăng nhập và `uvx` trên PATH. Có thể đặt biến môi trường `CODEX_BINARY` hoặc `UVX_BINARY` nếu chương trình nằm ngoài PATH. Giải nén ZIP trước khi chạy; không chạy từ bên trong ZIP.

```powershell
npm ci
npm run setup
npm start
```

`npm run setup` tạo khóa ghép cặp local, không yêu cầu khóa API. Không chia sẻ `.state/` hoặc `extension/local-config.js`. Nếu chuyển thư mục extension hoặc tạo lại khóa, chọn **Reload** cho extension trong Chrome. Bridge chỉ lắng nghe `127.0.0.1:8766`. Lần đầu kết nối notebook, `uvx` có thể mất một lúc để chuẩn bị Python và Colab MCP.

Nếu sidebar báo **Offline**, kiểm tra bridge đang chạy hoặc bấm ⚙ → **Kết nối lại**. Nếu chat được nhưng chưa đọc notebook, bấm **Kết nối notebook** và kiểm tra hộp kết nối trên tab Colab. Nếu kết nối hết thời gian, chọn ⚙ → **Quyền kết nối Colab**, đặt **Local network access / Loopback network** thành **Allow** cho riêng Colab, rồi thử lại. Nếu vừa chuyển notebook trong cùng tab hoặc đóng sidebar, kết nối lại khi cần. Dùng một tab kết nối cho mỗi notebook.

## Kiến trúc và kiểm thử

Chrome Side Panel → WebSocket local có khóa ghép cặp → Codex app-server (stdio, phiên đăng nhập sẵn) → Colab MCP của Google → notebook đang kết nối. Bridge liệt kê công cụ trực tiếp từ Colab theo mỗi lần gọi. Việc cài extension không yêu cầu sửa notebook hoặc sửa cấu hình MCP toàn cục. Lịch sử sidebar nằm trong `.state/sessions.json`; Codex lưu phiên của nó theo cơ chế CLI.

- `npm test`: xác minh khóa notebook, giữ phiên riêng và chặn thực thi khi tắt tùy chọn chạy cell.
- `npm run test:live -- --turn`: kiểm tra app-server thật và Colab MCP thật với frontend notebook giả lập; dùng một lượt Codex.
- `npm run test:ui`: kiểm tra extension thật trong Chromium, gửi yêu cầu đọc cell mẫu qua bridge và Codex. Thêm `-- --colab` để đọc notebook trống công khai trên Colab thật. Cài Chromium kiểm thử bằng `npx playwright install chromium` nếu cần. Dừng bridge đang chạy trước vì bài test dùng cùng cổng local.
- `npm run test:colab`: thử bắt tay với notebook trống công khai trên Colab trong hồ sơ Chromium sạch. Không chạy cell và không truy cập Drive.
- `npm run package`: tạo `dist/colab-codex-sidebar.zip` gồm mã nguồn và hướng dẫn; không đóng gói khóa ghép cặp, lịch sử hoặc `node_modules`.

Tham khảo: [Codex app-server](https://learn.chatgpt.com/docs/app-server), [Chrome Side Panel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel), [Google Colab MCP](https://github.com/googlecolab/colab-mcp).
