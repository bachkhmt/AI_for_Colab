# Bộ nhớ chung tiết kiệm token (T2, tiếp theo shared-handoff-memory)

Đổi provider hoặc model là nạp lại ngữ cảnh từ đầu, nên phần phải nạp phải nhỏ và có giới hạn cứng.

## Thiết kế
1. `handoff.brief` (tối đa 12.000 ký tự): yêu cầu đầu tiên, tin gần nhất, bước đã làm, lỗi, trạng thái cell. Không có kết quả công cụ. Bản chuyển cũ không có `brief` vẫn nạp 2 trang cuối.
2. `handoff_search {query}`: tìm không phân biệt hoa thường và dấu, trả tối đa 6 đoạn khoảng 500 ký tự kèm số trang, ưu tiên khớp nhiều từ rồi tới mới hơn.
3. `handoff_read {page}`: trang 8.000 ký tự thay vì 24.000.
4. Chat gọn: chuyển sang chính provider hiện tại (giữ model/effort), để đổi model mà không nạp lại cả chat. Bridge báo `compactChat: true`; bridge cũ không hiện nút.

Không làm: gọi model để tóm tắt (tốn thêm, không chạy được khi hết hạn mức); mở lại phiên cũ của provider (nạp lại cả phiên, đã hết bộ nhớ đệm).

## Tiêu chí
- Ngữ cảnh gửi ngay ≤ 14.000 ký tự với mọi chat; không chứa kết quả công cụ; còn yêu cầu đầu, tin cuối, lỗi, cell đang chạy.
- Tìm được nội dung nằm trong kết quả công cụ cũ, có và không dấu; không khớp thì nói rõ; đầu ra ≤ 5.000 ký tự; 8 triệu ký tự dưới 2 giây.
- Cả ba provider có hai công cụ chỉ khi chat được chuyển; hai công cụ không bị ghi ngược vào bộ nhớ.
- Chat gọn giữ model, tin, dự án, kết nối notebook; mở phiên mới; chat cũ nguyên vẹn.
- Đo lại 16 chat thật.

## Bổ sung: cắt theo nội dung (`bridge/brief.mjs`)
- Code dài: giữ chữ ký hàm/lớp, tham số, số trang có bản đầy đủ; code trong notebook thì đọc cell trực tiếp.
- Tin dài: giữa tin giữ các dòng có quyết định, số liệu, lỗi, tên file.
- Tin cũ bị bỏ ra: mục lục tối đa 3.000 ký tự kèm số trang, kết luận xếp theo độ quan trọng. Tổng vẫn ≤ 12.000.
- Chưa làm: tóm tắt bằng DeepSeek (riêng tư, cần API key); chỉ xét lại nếu cách này vẫn sót quyết định quan trọng.
