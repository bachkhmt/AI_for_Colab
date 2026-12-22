# Bộ nhớ chung khi chuyển provider, thêm OpenCode (T2)

Yêu cầu: chuyển chat được giữa mọi provider (hiện chỉ Claude ↔ Codex). Thêm provider mới không phải nối với từng provider cũ.

## Kiến trúc
```
nguồn ──(1) đọc lịch sử gốc, không bắt buộc──▶ BỘ NHỚ CHUNG (handoff.pages + tin nhắn sidebar) ──(2) importedContext──▶ đích
```
- Bộ nhớ chung là văn bản trung lập đã có trong `handoff.mjs`: các trang, phần gần nhất nạp ngay, phần còn lại đọc qua `handoff_read`. Module này không còn nhắc tới provider cụ thể nào.
- `bridge/native-history.mjs` (mới): một bảng `readers`, mỗi provider tối đa một hàm đọc lịch sử gốc thành bản ghi trung lập. Không có hàm thì dùng lịch sử sidebar và báo có thể thiếu.
- Nhận: mọi runtime nhận `importedContext` ở `thread/start`/`thread/resume`. Codex dùng app-server nguyên bản nên vẫn nạp bằng `thread/inject_items` trong `ensureThread`.
- Danh sách được phép = `PROVIDERS`. Bỏ `HANDOFF_PROVIDERS`. N provider cần N đầu nối, không phải N×(N−1).

## OpenCode
- Đã thử với OpenCode 2.3.2 thật và model giả: `POST /session/{id}/synthetic {id, text, resume:false}` đặt ngữ cảnh trước tin người dùng; gửi lại cùng `id` không nhân đôi, kể cả sau lượt đầu. Chỉ nạp lúc start: phiên chỉ được giữ khi đã nhận ngữ cảnh, nên resume không nạp lại. API v1: `session.prompt({noReply:true})` khi session chưa có tin.
- Nạp lỗi lúc start: xóa session vừa tạo, báo lỗi, không gửi tin người dùng.
- Đọc nguồn: `thread/history` của `OpenCodeRuntime`; v2 `GET /session/{id}/message` theo trang mới → cũ, v1 `session.messages`. Chỉ lấy `user`, `assistant` (text, tool đã biết), lỗi lượt; bỏ `synthetic`, `reasoning`, tệp. Giới hạn 20 giây và 8,4 triệu ký tự như các nguồn khác.
- Công cụ và quyền dựng từ `chatTools(session)`: thêm `handoff_read`, và công cụ đọc file dự án khi chat có `projectDir`. Mặc định cấm vẫn giữ.
- Chat dự án chuyển sang OpenCode giữ `projectDir` với công cụ chỉ đọc. Mở thư mục dự án từ tab OpenCode vẫn mở bằng Codex như cũ.

## Sidebar
- Bridge gửi `handoffProviders`. Sidebar hiện "Tiếp tục bằng" và một nút cho mỗi provider khác provider hiện tại. Bridge cũ chỉ có `providerHandoff` → chỉ Codex/Claude.

## Tiêu chí nghiệm thu
1. Chuyển được cả 6 chiều giữa Codex, Claude, OpenCode; giữ tin, tiến độ, projectDir, kết nối notebook; tắt quyền chạy cell; chat nguồn nguyên vẹn; không gọi model khi chuyển.
2. Chuỗi Codex → OpenCode → Claude → OpenCode: nội dung đầu chuỗi còn ở cuối chuỗi, không nhân đôi phần đã chép.
3. OpenCode nhận ngữ cảnh đúng một lần, trước tin người dùng, kể cả khi khởi động lại bridge trước hoặc sau lượt đầu. Nạp lỗi thì không gửi tin.
4. OpenCode gọi được `handoff_read`; tab OpenCode thường không có công cụ này; công cụ khác vẫn bị cấm.
5. Nguồn OpenCode: có kết quả công cụ gốc, không có reasoning, ảnh, ngữ cảnh đã chép. OpenCode không mở được hoặc quá giờ → vẫn chuyển bằng lịch sử sidebar, đánh dấu có thể thiếu.
6. Provider thứ tư giả chỉ khai báo trong `PROVIDERS` và factory (không có hàm đọc) chuyển được hai chiều với cả ba provider.
7. Sidebar hiện đủ nút, không tràn ở 320 px; bridge cũ không hiện OpenCode.
8. Chạy thật: OpenCode đã cài với model giả, chuyển vào và chuyển ra.

## Điều chỉnh sau phản biện
- `ensureThread` và `runtime()` truyền `importedContext`, `tools`, `instructions` cho mọi provider như nhau; chỉ Codex nạp bằng `thread/inject_items`. `PROVIDERS` tách ra `bridge/providers.mjs`.
- Quyền OpenCode (cấu hình v1/v2, session v1/v2, MCP) đều dựng từ `this.tools` của chat.
- v1: ngữ cảnh lọc bằng cả `synthetic` lẫn tiền tố đã biết; sau khi nạp thì đọc lại để chắc OpenCode đã nhận, nếu không thì báo cập nhật và không gửi tin.
- Lượt gửi chỉ bỏ qua `thread/resume` khi chính runtime hiện tại đã mở phiên đó.
- Một hạn 20 giây cho cả mở OpenCode và đọc lịch sử. Chuyển thất bại thì đóng runtime nếu do lần chuyển này mở ra.
- Mọi chat có `projectDir` đều kiểm tra thư mục trước khi gửi. Tab OpenCode có dự án đã ẩn không có trong danh sách chat dự án (giống tab OpenCode thường): chấp nhận.
- `providerHandoff: true` giữ lại cho sidebar cũ. Sidebar có tên dự phòng cho provider lạ.
- Kiểm thử: test có server giả v1 và v2; chạy thật với OpenCode 2.3.2. v1 thật chưa thử được vì máy không cài.
