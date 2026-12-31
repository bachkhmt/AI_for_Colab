# Xử lý lỗi

[Về README](../README.md) · Trong PowerShell, dùng `npm.cmd` thay cho `npm`.

| Hiện tượng | Cách xử lý |
| --- | --- |
| Sidebar báo **Offline** | Mở bridge, kiểm tra có dòng `Colab Codex Sidebar ready`, rồi chọn **Thiết lập → Kết nối lại**. |
| Chưa dùng được bộ tự khởi động | [Cài tự khởi động](installation.md#tự-khởi-động-bridge), kiểm tra ID tiện ích rồi tải lại tiện ích. Có thể chạy `npm start` trong lúc chờ. |
| Bridge đang chạy là bản cũ | Chờ lượt chat xong rồi chạy `npm run restart:bridge`. Nếu đã đổi thư mục hoặc ID, cài lại tự khởi động. |
| Thiếu cấu hình hoặc sai khóa ghép cặp | Chạy `npm run setup` trong đúng thư mục dự án, rồi tải lại tiện ích. |
| **Chưa đăng nhập** với Codex | Chạy `codex login` và `codex login status`, sau đó khởi động lại bridge. Với nhà cung cấp khác, xem [hướng dẫn đăng nhập](providers.md). |
| Không đọc được danh sách MCP của Codex | Chạy `codex` trong Terminal để xem lỗi trong `config.toml`, hoặc cập nhật Codex CLI. Bridge không mở chat khi chưa chắc đã tắt được MCP server riêng của bạn. |
| Có **Local** nhưng notebook chưa kết nối | Bấm **Kết nối notebook** và xem Colab có chờ xác nhận **Connect** không. Nếu hết thời gian, chọn **Thiết lập → Quyền kết nối Colab**, đặt **Local network access / Loopback network** thành **Allow**, rồi thử lại. |
| Notebook không còn phản hồi | Bấm **Kết nối notebook** để tạo kết nối mới. |
| Công thức trong notebook hiện ô vuông trên Mac | Colab trên macOS có thể không vẽ được chữ viết bằng `\mathcal`. Đổi thành `\mathscr`, ví dụ `$\mathscr{N}(\mu, \sigma^2)$`. |
| Chrome không hiện Colab-Buddy | Kiểm tra tiện ích đã bật trong đúng hồ sơ Chrome. Mở notebook Colab trước khi bấm biểu tượng. |
| Không tìm được `codex` hoặc `uv` | Mở lại terminal và kiểm tra bằng `which codex uv` (Windows: `where.exe codex.exe`, `where.exe uv.exe`). Nếu cài ở chỗ riêng, đặt [biến đường dẫn](installation.md#đường-dẫn-công-cụ-tùy-chỉnh). |
| `thread … already has an active writer` | Một phiên Codex khác đang giữ quyền ghi chat. Bridge tự tạo nhánh từ phần lịch sử đã hoàn tất. Nếu lượt cũ còn chạy, chờ hoặc dừng nó rồi gửi lại. Đừng xóa file khóa. |

Log của bridge tự khởi động nằm trong `.state/bridge.log`. Xem lại nội dung trước khi chia sẻ log với người khác.
