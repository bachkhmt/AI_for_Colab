# Kế hoạch tối ưu hiệu năng Codex for Colab

Ngày lập 2026-11-04. Mốc mã nguồn đã rà soát là `ea39dcd`.
Đã triển khai các giai đoạn 0–6. Giai đoạn 6 được kích hoạt vì benchmark PDF phát hiện chặn luồng bridge. Kết quả và giới hạn kiểm tra nằm trong [báo cáo hiệu năng](../../docs/performance.md). Các ngưỡng bên dưới là mục tiêu thiết kế ban đầu; xem báo cáo để phân biệt số đã đo và phạm vi chưa xác nhận, đặc biệt việc lưu notebook lên Drive sau khi tạo/sửa cell.

## Mục tiêu sử dụng

- Gõ, cuộn và bôi chọn nội dung ổn định khi Codex đang stream.
- Nhật ký hoạt động cập nhật nhanh, giữ trạng thái mở hoặc thu gọn do người dùng chọn.
- Code có màu cú pháp trong cả giao diện sáng và tối. Nội dung sao chép khớp tuyệt đối với code gốc.
- Chuyển notebook, tải lịch sử và kết nối lại bảo toàn dữ liệu đúng phiên.
- CPU, RAM và hàng đợi có giới hạn rõ ràng khi chat dài và mở nhiều notebook.

## Số đo xuất phát

Các phép thử dưới đây dùng dữ liệu giả lập trên bản hiện tại.

| Luồng | Kết quả đã tái hiện | Vấn đề cần xử lý |
| --- | --- | --- |
| Nhóm 100 hoạt động, đổi một hoạt động | 100 dòng DOM bị dựng lại | Cập nhật theo ID từng dòng |
| Cùng nhóm khi đã thu gọn | Vẫn dựng lại 100 dòng | Chỉ cập nhật phần tóm tắt, dựng nội dung khi mở |
| 100 hoạt động với sự kiện bắt đầu và kết thúc | 200 sự kiện truyền 1.747.882 byte | Truyền phần thay đổi thay cho toàn bộ nhóm |
| Một code block đã đóng, thêm 100 đoạn giải thích | 101 lần tô màu cùng code block | Tái sử dụng DOM và kết quả highlight của block ổn định |
| Lịch sử nhiều notebook | Mỗi lần lưu tuần tự hóa toàn bộ sessions | Lưu riêng dữ liệu thay đổi |
| Các notebook đã mở | Session và lịch sử tiếp tục nằm trong Map | Tải lịch sử theo nhu cầu và thu hồi phiên nhàn rỗi |

Bộ kiểm thử hiện có gồm 47 test đã đạt ở mốc xuất phát. Bổ sung test hành vi trước khi sửa từng luồng.

## Phạm vi và nguyên tắc

- Dùng stack hiện tại với JavaScript, Node.js, WebSocket và Playwright.
- Giữ hợp đồng dữ liệu lịch sử hiện tại gồm 300 bản ghi mỗi notebook, trang đầu 50 bản ghi và tối đa 100 hoạt động mỗi nhóm.
- Xác nhận nội dung, tô màu code, copy, Ctrl+Z trong ô nhập, bản nháp, file đính kèm và điều khiển model/effort bằng test hồi quy.
- Giới hạn thực thi cell, định danh notebook, kiểm tra pairing và xử lý timeout là điều kiện bắt buộc trong mọi giai đoạn.
- Đồng bộ lại trạng thái chỉ đọc snapshot. Việc sửa hoặc chạy cell cần tiếp tục tuân theo yêu cầu của người dùng.
- Đo riêng độ trễ giao diện, bridge và Colab. Độ trễ model hoặc Colab cần được ghi nhận riêng khi đánh giá độ mượt.
- Đo bằng dữ liệu giả lập hoặc notebook kiểm thử. Báo cáo hiệu năng ghi kích thước, thời gian và số đếm.

## Giai đoạn 0 — Dựng phép đo lặp lại được

### Công việc

Tạo script benchmark riêng, ví dụ `npm run bench:sidebar`, dùng trình duyệt và dữ liệu được kiểm soát.

Bộ tình huống gồm:

1. Lịch sử 50 và 300 bản ghi, nội dung văn bản và code.
2. Nhóm hoạt động có 1, 20 và 100 dòng, cả trạng thái mở và thu gọn.
3. Stream 200 cập nhật và đợt dồn 1.000 cập nhật, giữ thứ tự rõ ràng.
4. Code block 2.000 và 20.000 ký tự, gồm block đang viết và block đã đóng.
5. Chuyển qua lại giữa 1, 5 và 20 notebook.
6. File văn bản, PDF, DOCX và ZIP ở các kích thước đại diện, trong giới hạn 10 MB hiện có.

Thu thập thời gian từ nhận sự kiện đến cập nhật UI, thời gian render mỗi frame, long task từ 50 ms, số dòng DOM bị thay thế, số lần highlight, tổng byte WebSocket, số lần ghi file và heap sau khi các phiên đã nhàn rỗi.

Ghi phiên bản Node/Chromium, cấu hình máy, kích thước viewport, warm-up và số lượt đo. So sánh trên cùng môi trường. Lưu báo cáo trong `test-results/`.

### Nghiệm thu

- Có số đo baseline tái lập được cho từng tình huống.
- Kiểm tra CI chủ yếu dựa vào hành vi, số đếm và giới hạn dữ liệu để tránh test thời gian dễ chập chờn.
- Benchmark riêng báo p50/p95 và độ dao động. Mục tiêu trên máy tham chiếu là p95 cập nhật UI dưới 100 ms và p95 phần render dưới 16 ms trong luồng stream ổn định.
- Tách chi phí mở lịch sử ban đầu khỏi chi phí cập nhật liên tục.

## Giai đoạn 1 — Cập nhật nhật ký theo từng dòng

### Thiết kế

- Dùng ID hoạt động làm khóa và cập nhật nhãn, trạng thái, thời gian của đúng dòng.
- Dùng revision để bỏ qua nhóm không đổi, thay cho `JSON.stringify(message)` ở mỗi lượt kiểm tra.
- Giữ DOM của `details`, `summary` và những dòng đã ổn định.
- Khi thu gọn, cập nhật dữ liệu trong bộ nhớ và tóm tắt. Chỉ dựng các dòng cần thiết khi người dùng mở nhóm.
- Tiếp tục gom render theo `requestAnimationFrame`. Cập nhật cuối lượt phải được áp dụng chính xác kể cả khi còn frame đang chờ.

### Test trước khi sửa

- Đổi trạng thái một dòng trong nhóm 100 dòng, 99 dòng còn lại giữ nguyên node.
- Nhóm thu gọn nhận nhiều cập nhật mà không tạo lại danh sách.
- Mở nhóm sau đợt cập nhật phải thấy trạng thái mới nhất và thứ tự đúng.
- Các bản ghi đã vượt giới hạn 100 được thu hồi cùng tham chiếu DOM.
- Thu gọn, focus bàn phím, bôi chọn và chuyển notebook hoạt động đúng khi cập nhật dồn.

### Nghiệm thu

Một hoạt động thay đổi chỉ sửa một dòng cùng phần tóm tắt liên quan. Khi nhóm thu gọn, số dòng dựng lại cho mỗi cập nhật bằng 0.

### File chính

`extension/work-log.js`, `extension/sidepanel.js`, `tests/sidebar-ui.test.mjs`.

## Giai đoạn 2 — Render Markdown và tô màu code theo block

### Thiết kế

- Phân biệt các block đã ổn định với phần cuối đang stream.
- Tái sử dụng block đã đóng khi chỉ có văn bản phía sau thay đổi.
- Chỉ highlight khi code hoặc ngôn ngữ của block đó thay đổi.
- Với block đang viết, gom cập nhật màu theo ngân sách frame. Nếu benchmark cho thấy highlight vượt ngân sách, đánh giá worker hoặc tần suất highlight thấp hơn.
- Dùng nội dung cuối từ `item/completed` làm trạng thái chuẩn. Khi nội dung cuối khác phần stream, xác định lại các block bị ảnh hưởng.
- Cache và tham chiếu DOM có vòng đời theo lịch sử đang tải, để thu hồi khi xóa chat hoặc rời phiên.

### Test trước khi sửa

- Một block đã đóng và 100 cập nhật văn bản phía sau chỉ có một lần highlight.
- Block đang mở, fence bị chia giữa hai sự kiện, nhiều block và nội dung cuối khác delta đều render đúng.
- Chuỗi HTML trong code được hiển thị như code.
- Nút copy luôn lấy code gốc, cả trước và sau khi đổi theme.
- Văn bản đang được chọn trong block ổn định giữ nguyên khi phần khác cập nhật.

### Nghiệm thu

Giảm số lần highlight của ca baseline từ 101 xuống 1. Màu cú pháp và kết quả sao chép vượt qua test ở cả sáng và tối.

### File chính

`extension/render.js`, `extension/sidepanel.js`, các test trình duyệt.

## Giai đoạn 3 — Giảm lưu lượng realtime và bảo vệ hàng đợi

### Thiết kế

- Bổ sung thương lượng khả năng truyền delta khi auth. Client cũ tiếp tục nhận dạng sự kiện đầy đủ mà nó hiểu.
- Snapshot ban đầu chứa nhóm đầy đủ. Các cập nhật sau chứa định danh notebook, thread, turn, group, entry cùng revision và trường thay đổi.
- Sự kiện đến trùng được bỏ qua. Nếu có khoảng trống revision hoặc mất kết nối, client lấy lại snapshot của đúng nhóm đang thuộc notebook đã bind.
- Bảo toàn trạng thái cuối, lỗi và thứ tự hoạt động khi gom cập nhật.
- Theo dõi `bufferedAmount` và đặt giới hạn byte cho hàng đợi từng client. Khi vượt giới hạn, client kết nối lại và nạp trạng thái mới nhất theo giao thức đã thương lượng.
- Dùng chung chuỗi JSON đã serialize khi nhiều client nhận cùng một payload.
- Các thao tác cập nhật dữ liệu model phải hoàn tất trước khi quyết định gom hoặc bỏ qua một lần render.

### Test trước khi sửa

- Sự kiện đến trùng, thiếu revision, reconnect, mở sidebar lần đầu và client cũ.
- Đổi notebook hoặc reset chat trong lúc snapshot đang tải.
- Client nhận chậm và hàng đợi quá giới hạn.
- Trạng thái lỗi và kết thúc xuất hiện đúng sau các đợt sự kiện dồn.
- Đồng bộ lại chỉ yêu cầu dữ liệu trạng thái.

### Nghiệm thu

Cùng ca 100 hoạt động dùng cho baseline, tổng dữ liệu truyền mục tiêu tối đa 200 KiB. Mỗi client có hàng đợi bị chặn theo byte và khôi phục được trạng thái sau khi kết nối lại.

### File chính

`bridge/activity.mjs`, `bridge/runtime.mjs`, `bridge/server.mjs`, `extension/bridge-client.js`, `extension/sidepanel.js`.

## Giai đoạn 4 — Lưu riêng từng notebook, di chuyển dữ liệu an toàn

### Thiết kế

- Dùng file lịch sử riêng cho từng notebook, định danh file bằng hash của URL đã chuẩn hóa.
- Một index nhỏ giữ metadata cần cho danh sách phiên và định tuyến.
- Ghi các notebook nằm trong tập dirty. Gom lần ghi gần nhau và dùng ghi file tạm rồi rename.
- Chốt dữ liệu cần bền vững trước các điểm xác nhận quan trọng, khi kết thúc lượt và khi đóng bridge.
- File notebook là nguồn dữ liệu chuẩn cho revision của chính nó. Index phải khôi phục được khi lần ghi bị ngắt giữa hai bước.
- Di chuyển từ `.state/sessions.json` theo cách có thể chạy lại. Xác nhận các file mới rồi mới chốt manifest phiên bản mới.
- Giữ bản dữ liệu cũ làm bản sao phục hồi. Bảo toàn thread ID, model, effort, nội dung và lịch sử hoạt động.

### Test trước khi sửa

- Dữ liệu từ trước tính năng activity và dữ liệu có activity.
- Mất quyền ghi, ghi đồng thời, một notebook lỗi trong khi notebook khác lưu thành công.
- Tiến trình bị ngắt trước rename, sau rename và trước cập nhật index.
- Migration bị ngắt giữa chừng, chạy lại migration và index cần phục hồi.
- Shutdown khi đang stream, sau đó khởi động lại và đọc lịch sử.

### Nghiệm thu

Một notebook thay đổi chỉ ghi lịch sử notebook đó cùng metadata cần thiết. Toàn bộ bộ dữ liệu migration đối chiếu được nội dung và định danh phiên sau khi khởi động lại.

### File chính

`bridge/runtime.mjs`, một module lưu trữ nếu cần để tách logic I/O, test storage và test server.

## Giai đoạn 5 — Thu hồi RAM của các phiên nhàn rỗi

### Thiết kế

- Khởi động bridge bằng index metadata, tải lịch sử khi mở notebook.
- Duy trì ánh xạ thread ID tới session để định tuyến sự kiện.
- Đề xuất cache tối đa 5 lịch sử nhàn rỗi đã tải. Giá trị này cần được kiểm tra bằng benchmark.
- Pin phiên đang chạy lượt chat, đang kết nối, đang có client sở hữu hoặc đang ghi dữ liệu.
- Chỉ thu hồi lịch sử sau khi ghi hoàn tất. Khi mở lại, tải đúng dữ liệu từ disk.
- Thu hồi cache render, listener và tham chiếu DOM theo vòng đời tương ứng ở trình duyệt.

### Test trước khi sửa

- Chuyển qua 20 notebook, lặp lại 100 vòng, rồi quay lại notebook đầu tiên.
- Một phiên đang stream trong khi nhiều phiên khác bị thu hồi.
- Một phiên đang ghi hoặc ghi lỗi phải giữ dữ liệu cần phục hồi.
- Trạng thái worker, quyền chạy cell và kết quả muộn vẫn thuộc đúng notebook.
- Không còn tham chiếu DOM hoặc cache lịch sử tăng theo số lần chuyển tab sau khi đạt giới hạn.

### Nghiệm thu

Số lịch sử nhàn rỗi trong RAM được giới hạn ở mức cấu hình. Heap sau warm-up có xu hướng ổn định trong benchmark chuyển notebook, và mọi phiên được mở lại đều đúng dữ liệu.

## Giai đoạn 6 — Cô lập xử lý file nếu phép đo cho thấy nghẽn

### Điều kiện triển khai

Benchmark file xác nhận việc trích xuất làm bridge phản hồi chậm hoặc tạo long task đáng kể.

### Thiết kế

- Chuyển tác vụ trích xuất nặng sang worker, với hàng đợi hữu hạn, timeout và số việc đồng thời phù hợp máy tham chiếu.
- Áp dụng giới hạn byte, trang và ký tự đang có ở cả đầu vào lẫn đầu ra worker.
- Hủy tác vụ theo vòng đời yêu cầu, đặc biệt khi đổi notebook hoặc đóng bridge.
- Đánh giá chuyển buffer có quyền sở hữu rõ ràng để hạn chế bản sao dữ liệu.

### Test trước khi sửa

- PDF, DOCX, ZIP hợp lệ và hỏng, file sát giới hạn kích thước, worker timeout hoặc thoát bất thường.
- Gửi nhiều file ở các notebook khác nhau trong khi chat đang stream.
- Kết quả về sau khi người dùng đã chuyển notebook.
- File khác tiếp tục dùng được sau khi một worker gặp lỗi.

### Nghiệm thu

Luồng chat và trạng thái bridge đáp ứng ngân sách độ trễ khi có tác vụ trích xuất chạy nền. Giữ định dạng và nội dung preview tương thích với bản hiện tại.

## Kiểm tra cuối và phát hành

Mỗi giai đoạn đi theo thứ tự viết test tái hiện, chạy test để xác nhận vấn đề, sửa, rồi so baseline với bản mới. Mỗi commit cần mô tả phạm vi, số đo và điều kiện kiểm tra.

Trước khi phát hành:

1. Chạy toàn bộ unit, browser và server integration test.
2. Chạy lại bộ benchmark đúng môi trường baseline và lưu bảng so sánh p50/p95, byte truyền, DOM, highlight và RAM.
3. Kiểm tra tiện ích thật với Codex app-server và notebook giả lập.
4. Kiểm tra đọc notebook Colab công khai bằng bài smoke hiện có.
5. Kiểm tra tạo hoặc sửa cell trên notebook thử nghiệm có quyền lưu. Xác nhận lưu notebook trước khi kiểm tra reload.
6. Kiểm tra gõ, paste, Ctrl+Z, upload, copy code, bôi chọn, cuộn, xem lịch sử, thu gọn hoạt động, đổi model/effort và sáng/tối ở sidebar 320/390/600 px.
7. Kiểm tra client cũ và mới, dữ liệu cũ, ngắt kết nối, dừng lượt và shutdown.
8. Đóng gói ZIP, kiểm tra có đủ module mới, cập nhật README và commit lên GitHub sau khi các kiểm tra đạt.

Việc lưu lịch sử chat ở bridge và việc lưu notebook lên Drive là hai đường dữ liệu riêng. Tiêu chí hiệu năng cần đi cùng kiểm tra lưu notebook có xác nhận. Báo cáo tạo cell thành công phải phản ánh đúng mức xác nhận mà tích hợp thực sự có.

## Thứ tự triển khai

`0 → 1 → 2 → 3 → 4 → 5`. Giai đoạn 6 được quyết định từ phép đo file.

Đợt ưu tiên đầu gồm baseline, nhật ký theo từng dòng và cache code block. Đợt tiếp theo gồm giao thức delta, lưu riêng và cache lịch sử. Chốt số đo thực tế trước khi mở rộng phạm vi tối ưu.
