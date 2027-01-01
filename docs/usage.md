# Sử dụng hằng ngày

[Về README](../README.md)

## Mở và dừng bridge

Nếu đã [cài tự khởi động](installation.md#tự-khởi-động-bridge), chỉ cần mở sidebar. Nếu chưa, chạy `npm start` (Windows: `Start Codex Sidebar.cmd`) trước.

Trong **Thiết lập**:

- **Tự khởi động bridge** được lưu theo hồ sơ Chrome. Tắt công tắc không dừng bridge đang chạy.
- **Dừng bridge** dừng dịch vụ cho mọi sidebar, sau khi lưu lịch sử. Bridge từ chối dừng khi còn phiên đang xử lý. Các sidebar không tự bật lại cho tới khi bạn bấm **Khởi động bridge** hoặc khởi động lại Chrome.

Bridge tự mở sẽ dừng sau khoảng 2 phút không có sidebar, tác vụ hay dữ liệu chờ ghi. Bridge mở thủ công chạy cho tới khi bạn dừng.

## Kết nối notebook

Bấm **Kết nối notebook** để ghép sidebar với notebook đang mở. Tab Colab có thể tải lại. Đọc và sửa cell không cần runtime; chỉ cần runtime khi chạy code.

Kết nối được giữ cho đến khi bạn đóng sidebar, tải lại hoặc đổi notebook, dừng bridge, hoặc Colab chặn tài khoản. Cell chạy lâu và output quá lớn không làm ngắt kết nối. Nếu sidebar mất liên lạc với bridge, notebook được giữ thêm 15 giây để nối lại.

Lưu lịch sử chat trên máy và lưu notebook lên Google Drive là hai việc riêng. Trước khi tải lại notebook vừa sửa, kiểm tra Colab báo đã lưu.

## Quyền chạy cell

**Cho phép chạy cell** mặc định tắt và tắt lại mỗi lần đổi tab chat. Khi tắt, trợ lý chỉ dùng được bảy công cụ tài liệu: `get_cells`, `list_cells`, `add_code_cell`, `add_text_cell`, `update_cell`, `delete_cell` và `move_cell`. Mọi công cụ khác, kể cả công cụ mới của Colab, đều cần bật công tắc.

Công tắc không ngăn việc sửa cell. Nếu chỉ muốn đọc, hãy ghi rõ "đừng sửa hoặc chạy cell" trong yêu cầu.

**Dừng** ngắt lượt trả lời, không ngắt cell đang chạy trên Colab. Muốn dừng cell, dùng nút dừng của Colab.

Nếu Colab báo tài khoản bị chặn vì chính sách, bridge ngắt kết nối và tắt quyền chạy cell. Xem thông báo của Google và dùng quy trình kháng nghị khi cần. Chỉ kết nối lại sau khi quyền truy cập được khôi phục; không dùng tài khoản hoặc runtime khác để vượt lệnh chặn.

## Tab chat và lịch sử

- Nút **+** ở đầu sidebar mở tab chat mới với ngữ cảnh riêng. Chờ lượt trả lời xong hoặc bấm **Dừng** trước khi đổi tab.
- Nút **×** ẩn tab, không xóa lịch sử trên máy. Chat Codex hoặc Claude gắn với [thư mục dự án](#thư-mục-dự-án) có thể mở lại từ biểu tượng thư mục, với nhãn **Đã ẩn**. Các chat khác hiện chưa mở lại được từ sidebar.
- Các tab dùng chung kết nối notebook. Bản nháp và file đang chọn được giữ riêng cho từng tab, và mất khi đóng hoặc tải lại sidebar.
- Nhóm **Đang làm việc / Đã làm việc** liệt kê công cụ đã gọi, kết quả và thời gian. Bấm tiêu đề để mở hoặc thu gọn.
- Câu trả lời hiển thị bảng, danh sách, code và công thức LaTeX (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`).
- Sidebar hiện 50 tin nhắn gần nhất. Bấm **Xem tin nhắn trước** để tải thêm.

## Đính kèm file

Nút **+** trong ô chat mở hộp chọn file. Bạn cũng có thể kéo thả file hoặc dán ảnh.

| Loại | Trợ lý nhận được |
| --- | --- |
| Ảnh PNG, JPEG, WebP | Toàn bộ ảnh |
| PDF | Văn bản của tối đa 20 trang đầu |
| DOCX, văn bản, mã nguồn | Văn bản |
| Notebook `.ipynb` | Nội dung cell, tối đa 2.000 ký tự mỗi cell, không kèm output |
| ZIP | Danh sách file và trích đoạn một số file văn bản |

Phần văn bản xem trước được giới hạn 12.000 ký tự cho mỗi file; trợ lý biết khi nội dung bị cắt.

## Nhập bằng giọng nói

Bấm nút micro để đọc tin nhắn bằng tiếng Việt. Lần đầu, chọn **Cho phép** trong cửa sổ vừa mở rồi bấm lại nút micro. Chữ hiện ngay tại con trỏ và không tự gửi.

Bấm micro lần nữa, nhấn `Esc` hoặc gõ phím để dừng nghe. Micro cũng tự tắt sau khoảng 1 phút im lặng. Nhấn `Ctrl+Z` (`Cmd+Z` trên Mac) ngay sau khi dừng để bỏ đoạn vừa đọc. Thuật ngữ tiếng Anh dễ bị nhận sai và chữ không có dấu câu.

Chrome gửi âm thanh tới dịch vụ của Google. Xem [dữ liệu giọng nói](privacy.md#nhập-bằng-giọng-nói).

## Thư mục dự án

Bấm biểu tượng thư mục ở đầu sidebar, chọn **Duyệt…** hoặc dán đường dẫn tuyệt đối, rồi chọn:

- **Chat mới trong dự án** để mở chat gắn với thư mục đó.
- Một chat có sẵn trong danh sách. Tab Claude liệt kê các phiên Claude Code, gồm cả chat của sidebar chạy trong thư mục đó; tab Codex và OpenCode liệt kê các chat Codex. Chat đã có tab trong notebook này mở lại đúng tab cũ. Với chat khác, sidebar chép văn bản từ tối đa 12 lượt đã hoàn tất; chat gốc giữ nguyên.

Trợ lý đọc được file văn bản UTF-8 tối đa 64 KiB trong thư mục, không ghi được. File chứa thông tin đăng nhập bị từ chối và khóa trong file khác được che; xem [phạm vi bảo vệ](privacy.md#chat-trong-dự-án). Không chọn được thư mục home, thư mục gốc hoặc thư mục như `~/.ssh`.

Chat dự án mới của Claude chạy ngay trong thư mục bạn chọn, như Codex. Chat dự án Claude tạo trước bản cập nhật này tự chuyển sang thư mục dự án ở tin nhắn tiếp theo, kèm ngữ cảnh Claude đang dùng; phiên cũ được giữ nguyên. Nếu chat dài đã được Claude tóm gọn, bản mới trong Claude desktop chỉ hiện từ lần tóm gọn gần nhất; sidebar vẫn hiện lịch sử như trước.

### Mở chat trong Claude desktop

Claude desktop không tự hiện các chat do sidebar tạo. Khi chat Claude đã có câu trả lời, bấm biểu tượng mũi tên ở cuối thanh tab (**Mở chat trong Claude desktop**) để tiếp tục cùng phiên đó trong ứng dụng. Nút này có trên macOS và Windows, kể cả với chat không gắn dự án.

- Chat hiện dưới đúng thư mục dự án bạn đã chọn khi mở, với tên gồm tên notebook và tin nhắn đầu tiên. Chat tạo trước bản cập nhật cần thêm một tin nhắn để chuyển thư mục rồi mới mở được.
- Trong Claude desktop, Claude không điều khiển được notebook và dùng công cụ, quyền của ứng dụng đó thay cho giới hạn của sidebar. Để làm việc với notebook, nhắn tiếp ở đúng tab chat trong sidebar; bridge báo cho Claude biết công cụ notebook đã có lại.
- Chỉ nhắn ở một nơi tại một thời điểm. Nhắn ở cả hai nơi cùng lúc có thể làm lịch sử bị tách nhánh.
- Tin nhắn gửi trong Claude desktop không hiện ở sidebar.

Nếu bạn đã đổi tên thư mục Git, chat Claude cũ có thể hiện với nhãn **Thư mục cũ** khi metadata của Claude Desktop khớp một thư mục cũ có cùng origin. Đối chiếu tên trước khi mở nếu bạn từng xóa và clone lại repository.

## Dùng chung notebook

Mỗi người cài tiện ích, chạy bridge và đăng nhập AI trên máy của mình. Tài khoản Google trên tab Colab quyết định quyền với notebook. Chỉnh sửa xuất hiện trong notebook chung, còn lịch sử chat chỉ nằm trên máy từng người.

## Giới hạn

| Mục | Giới hạn |
| --- | --- |
| File đính kèm | 5 file, tổng 10 MB mỗi tin nhắn |
| Lịch sử | 300 tin nhắn mỗi chat, 100 hoạt động mỗi nhóm |
| Đọc tổng quan notebook | 10 cell đầu, chưa kèm output, rồi đọc tiếp khi cần |
| Một phản hồi của notebook | 8 MiB, tính cả ảnh |
| Đọc cell kèm output | Chờ 90 giây |
| Chạy cell | Chờ 3 phút mỗi lần gọi; sau đó cell vẫn chạy và trợ lý chờ tiếp bằng `wait_for_running_cell` |
| Đọc PDF, DOCX, ZIP | 30 giây, tối đa 4 tác vụ chờ |

Một thao tác sửa quá giờ có thể đã hoàn tất trên Colab, nên trợ lý phải đọc lại notebook trước khi lặp lại. Nếu output quá lớn, dùng ảnh độ phân giải thấp hơn hoặc đính kèm ảnh trong chat.
