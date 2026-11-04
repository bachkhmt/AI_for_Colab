# Hiệu năng sidebar — 04/11/2026

Đã tối ưu render chat, nhật ký realtime, lưu lịch sử, cache phiên và trích xuất file. Giao diện giữ nguyên màu emerald, tin nhắn người dùng bên phải, code có màu và nút sao chép.

## Môi trường và cách đo

Windows, Node.js 22.23.1, Intel Core i5-13400F, Chromium qua Playwright. Baseline render/protocol lấy trước thay đổi, từ mã tại `ea39dcd`, bằng cùng script benchmark đã thêm trước khi sửa. File đo đều là dữ liệu giả lập; không dùng lịch sử hoặc tài liệu cá nhân.

Kết quả mô tả workload cụ thể, không phải bảo đảm tốc độ trên mọi máy hoặc mạng. JSON chi tiết nằm trong `test-results/` sau khi chạy benchmark; thư mục này không được commit.

## Kết quả

| Phép đo | Trước | Sau |
| --- | ---: | ---: |
| Nhật ký 100 công cụ, 200 sự kiện, tổng byte JSON | 1.747.482 | 162.987 |
| Dòng DOM bị thay khi cập nhật một hoạt động trong nhóm 100 dòng | 100 | 0 |
| Dòng DOM bị thay khi cập nhật nhóm đang thu gọn | 100 | 0 |
| Lần tô màu code hoàn tất khi thêm 100 phần giải thích | 101 | 1 |
| p95 gọi render phần giải thích trong microbenchmark | 0,20 ms | 0,10 ms |
| Lưu một notebook trong bộ 20 notebook × 300 tin: byte ghi | 6.915.911¹ | 345.955 |
| Lịch sử nhàn rỗi giữ trong RAM sau 2.020 lần mở | 20¹ | 5 |
| Lịch sử nạp ngay lúc khởi động với định dạng mới | 20¹ | 0 |
| Heartbeat bridge bị trễ nhất khi trích xuất PDF, lần đo lặp độc lập | 287,95 ms | 12,19 ms |
| Tổng thời gian PDF của lần đo đó | 332,81 ms | 405,48 ms |

¹ Số tham chiếu lưu/nạp toàn bộ được tính từ cùng bộ dữ liệu benchmark; không phải so sánh heap của hai tiến trình phiên bản khác nhau. Một lần lưu mới ghi đúng một file lịch sử, không ghi lại danh mục nếu metadata không đổi.

Dữ liệu nhật ký giảm **90,7%**, lượng ghi khi lưu một notebook giảm khoảng **95%** trong các bộ dữ liệu trên. Worker có chi phí khởi động: mục tiêu là giữ luồng bridge đáp ứng trong khi đọc file, không làm mọi lần trích xuất xong sớm hơn. Lần đo PDF ban đầu ghi nhận heartbeat trễ 844 ms; lần đo lặp sau khi cache hệ điều hành đã ấm dùng số trong bảng.

Stress lịch sử mở 20 notebook, mỗi notebook 300 tin, rồi lặp 100 vòng (2.020 lần mở, tính cả warm-up). p50 mở lịch sử **1,24 ms**, p95 **2,19 ms**. Heap sau GC tăng **90.208 byte** từ sau warm-up đến cuối, và lịch sử mở lại giữ đúng nội dung. Đây là phép đo heap Node trong workload hữu hạn, chưa chứng minh không có rò rỉ trong mọi phiên sử dụng dài ngày.

Microbenchmark render đo lời gọi DOM, không đo toàn bộ thời gian mạng, model, paint và tương tác trên notebook thật. Các giá trị gần 0 chịu giới hạn độ phân giải timer; không diễn giải là không tốn CPU.

## Các thay đổi

- Nhật ký giữ node theo ID, chỉ sửa dòng thay đổi; khi thu gọn, hoãn cập nhật danh sách đến lúc mở lại.
- Markdown giữ lại các đoạn không đổi. Code đã hoàn tất không bị tô màu lại khi phần giải thích tiếp tục stream; nội dung code cuối lượt vẫn được cập nhật khi thay đổi.
- Bridge thương lượng `workDelta` với client. Mỗi sự kiện gửi các entry thay đổi và revision; khi thiếu sự kiện, sidebar đọc snapshot rồi áp dụng các sự kiện đến trong lúc chờ. Kết quả của notebook/thread cũ được loại bỏ. Client cũ nhận bản đầy đủ.
- Queue WebSocket giới hạn 8 MiB; client nhận quá chậm được ngắt để kết nối lại và lấy trạng thái. Không tự chạy lại công cụ notebook.
- `.state/sessions-index.json` lưu metadata, `.state/sessions/<sha256>.json` lưu từng notebook. Ghi file tạm rồi rename. Migration chỉ công bố index mới sau khi ghi đủ lịch sử và giữ nguyên `.state/sessions.json` cũ để phục hồi.
- Lịch sử nạp theo yêu cầu, gộp các yêu cầu tải trùng và giữ tối đa 5 lịch sử nhàn rỗi. Phiên đang được xem, đang gửi, đang chạy/kết nối, chưa lưu hoặc đang ghi không bị thu hồi. Ánh xạ thread ID giúp định tuyến sự kiện thường xuyên không cần quét toàn bộ phiên.
- Một worker trích xuất PDF/DOCX/ZIP hoặc file từ 256 KB; tối đa 4 tác vụ chờ, timeout 30 giây, giải phóng worker sau 30 giây nhàn rỗi. Lỗi/timeout/hủy không làm hỏng hàng đợi; tác vụ sau có thể tạo worker mới. Giữ giới hạn 5 file / 10 MB, preview 12.000 ký tự và PDF tối đa 20 trang. Bộ đệm truyền sang worker thuộc quyền sở hữu riêng, không detach buffer của caller.

## Chạy lại

```powershell
npm.cmd test
npm.cmd run bench:sidebar -- optimized
npm.cmd run bench:storage
npm.cmd run bench:attachments -- baseline
npm.cmd run bench:attachments -- optimized
node scripts/smoke-timeout.mjs
npm.cmd run test:colab
npm.cmd run test:ui
npm.cmd run package
```

`test:ui` cần bridge thông thường đã dừng vì dùng cùng cổng, và dùng một lượt Codex thật. Các benchmark không gọi model. Chạy benchmark riêng khi máy không có tác vụ CPU nặng để giảm nhiễu. Muốn dựng lại baseline render, dùng checkout riêng tại `ea39dcd` và script `bench-sidebar.mjs` của thay đổi này; script tự dùng giao thức đầy đủ nếu chưa có module delta.

## Phạm vi kiểm tra và giới hạn

Test bao phủ revision trùng/thiếu, snapshot về muộn, terminal event đến trong lúc khôi phục, đổi notebook, code/copy, cuộn/lịch sử, bản nháp/file, native undo/redo, giao diện 320/390/600 px ở sáng/tối, ghi lỗi/retry, migration lỗi giữa chừng, LRU và pin phiên, hàng đợi file đầy, worker chết/timeout/hủy, file hợp lệ/hỏng và text sát 10 MB.

Toàn bộ **65 test** đã đạt. Smoke tích hợp đã thử tiện ích Chromium + bridge + Codex thật với Colab giả lập, đọc notebook trống Colab công khai và hủy một worker Python bị treo trong khi notebook khác vẫn dùng được. Không có cell thật nào được chạy trong các bài smoke này.

Chưa kiểm tra tạo/sửa rồi reload trên notebook Drive có quyền ghi. Lưu lịch sử chat và lưu notebook lên Drive là hai đường dữ liệu riêng; bản này không bổ sung xác nhận autosave của Colab. Trước khi reload sau khi sửa cell, kiểm tra Colab đã lưu.

Đổi nội dung bên trong code block còn đang viết vẫn cần render/tô màu lại trong giới hạn 20.000 ký tự sẵn có. Giải mã base64 và kiểm tra đầu vào file vẫn chạy trên bridge trước khi chuyển tác vụ nặng sang worker. Độ trễ model, mạng, GPU runtime và quota Colab nằm ngoài các phép đo này.
