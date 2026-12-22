# Nhập prompt bằng giọng nói trong sidebar (T2)

Yêu cầu: "tích hợp voice, prompt bằng voice như tôi đang làm" = đọc chính tả vào ô chat. Không phải trợ lý trả lời bằng giọng nói, không có lệnh thoại.

## Đã kiểm chứng
- Chrome 159 thật, hồ sơ tạm, `SpeechRecognition` `vi-VN`, `continuous` + `interimResults`: nhận đúng câu tiếng Việt. Thuật ngữ tiếng Anh xen vào hay sai ("notebook" → "nốt"), không có dấu câu. Do đó người dùng phải xem và sửa trước khi gửi.
- Kết quả chốt (`isFinal`) có thể đến sau hơn 10 giây nếu cứ nghe; sau `stop()` thì khoảng 0,1 giây. Nên chữ tạm phải hiện ngay trong ô chat.
- Side panel không hiện được hộp xin quyền micro; quyền gắn với origin của tiện ích. Phải xin ở một trang tiện ích trong cửa sổ thường.
- Đổi tab trong lúc dùng có thể ẩn side panel (panel gắn theo tab), nên trang xin quyền mở bằng `chrome.windows.create({type:'popup'})`, không mở tab mới.
- Manifest không cần thêm quyền.

## Thiết kế
- `extension/voice-input.js`: lớp `VoiceInput({ prompt, onChange, onMessage, Recognition })`, không biết gì về bridge.
  - `start()`: nhớ `before`/`after` quanh con trỏ (thay phần đang chọn). Mỗi kết quả ghi lại `before + chữ + after`, con trỏ sau phần vừa đọc. Tự thêm khoảng trắng ở hai đầu khi cần, viết hoa chữ đầu nếu ở đầu ô hoặc sau `.!?` hay xuống dòng. Cắt theo `maxLength`.
  - `stop()`: gọi `recognition.stop()`, đợi kết quả chốt rồi kết thúc. Gọi lần hai khi đang đợi thì `finish()`.
  - `finish()`: giữ nguyên chữ đang có, `abort()`, bỏ qua mọi kết quả đến muộn.
  - Nếu giá trị ô khác giá trị lần ghi trước (người dùng gõ, đổi chat, khôi phục nháp...) thì kết thúc, không ghi đè.
  - Chrome tự kết thúc phiên (giới hạn thời gian): nghe tiếp nếu phiên đó có chữ; nếu không có chữ thì dừng, để không giữ micro khi im lặng và không lặp vô hạn.
  - Khi kết thúc: đưa cả đoạn vào lịch sử hoàn tác bằng một lần `execCommand('insertText')` nếu ô đang có focus.
- `extension/sidepanel.*`: nút micro cạnh nút đính kèm (`aria-pressed`, đổi nhãn), dòng "Đang nghe…". Bấm nút để bật/tắt, Esc để dừng. Gõ phím, gửi, đổi chat/notebook, ẩn sidebar đều kết thúc nghe. Enter/Gửi lúc đang nghe thì gửi đúng chữ đang thấy.
  - Quyền: `navigator.permissions.query({name:'microphone'})`; `granted` → nghe; còn lại → mở cửa sổ xin quyền.
  - Lỗi: map `not-allowed`, `service-not-allowed`, `audio-capture`, `network`, `language-not-supported`, `no-speech` sang tiếng Việt có cách xử lý.
  - Trình duyệt không có API → ẩn nút.
- `extension/microphone.html` + `microphone.js`: giải thích, gọi `getUserMedia`, tắt track ngay, tự đóng khi được phép; bị chặn thì hướng dẫn và có nút mở cài đặt.
- `docs/privacy.md`, `README.md`: Chrome gửi âm thanh tới dịch vụ của Google; bridge không nhận âm thanh; micro chỉ bật khi bấm.

## Tiêu chí nghiệm thu (test UI với SpeechRecognition giả trừ khi ghi khác)
1. Bấm micro khi đã có quyền → bắt đầu nghe `vi-VN`; chữ tạm hiện trong ô, chữ chốt thay chữ tạm, không lặp.
2. Chèn đúng vị trí con trỏ giữa nháp có sẵn, khoảng trắng đúng; nháp giữ nguyên.
3. Enter lúc đang nghe gửi đúng chữ đang thấy; kết quả muộn không vào ô trống.
4. Gõ phím, đổi tab chat, đổi notebook, ẩn trang đều dừng nghe; kết quả muộn không ghi vào chat khác.
5. Phiên tự hết khi có chữ → nghe tiếp, giữ chữ cũ; im lặng → dừng, không lặp.
6. Chưa có quyền → mở cửa sổ popup xin quyền, không gọi `start()`. Lỗi có thông báo tiếng Việt.
7. Hoàn tác (Cmd/Ctrl+Z) bỏ đoạn vừa đọc.
8. Không có API → không thấy nút; không tràn ngang ở 320 px, sáng/tối.
9. Test hiện có vẫn đạt. Kiểm tra thật: module chạy trong Chrome thật với âm thanh tiếng Việt mẫu; tiện ích nạp trong Chromium mở được trang xin quyền.

Không làm: lệnh thoại, tự gửi, đọc câu trả lời thành tiếng, chọn ngôn ngữ, nhận giọng trên máy.

## Điều chỉnh sau phản biện
- Kết thúc nghe tường minh ngay đầu `saveDraft`/`restoreDraft`, khi gửi, khi bấm chuyển provider hoặc gợi ý, `visibilitychange`, `pagehide`. So sánh giá trị ô và con trỏ chỉ là lớp chặn cuối.
- `beforeinput`/`compositionstart` (gõ phím, Telex) kết thúc nghe trước khi chữ của người dùng vào ô. Chỉ viết lại để hoàn tác khi kết thúc tự nhiên và ô chưa đổi. Lịch sử hoàn tác cũ hơn lần đọc có thể mất: chấp nhận.
- Người dùng dời con trỏ trong lúc nghe: kết quả sau đó không ghi nữa, kết thúc nghe.
- Chỉ nghe tiếp khi phiên tự hết, không lỗi, có chữ, chưa bấm dừng. Dồn chữ cũ (kể cả tạm) trước khi nghe tiếp; mỗi kết quả dựng lại từ toàn bộ `results`.
- `stop()` quá 2 giây không có `end` thì `finish()`.
- Đang hỏi quyền mà bấm lần nữa, gửi hay đổi chat thì hủy lần bắt đầu đó.
- Sau khi cấp quyền: báo bấm lại nút micro, không tự nghe. "Chỉ lần này" có thể hết hạn; khi đó cửa sổ xin quyền mở lại.
- Tiêu chí thêm: đổi giữa hai chat trống; lỗi rồi `end` không nghe tiếp; sự kiện muộn của phiên đã hủy; `stop()` quá giờ; bấm đúp; dời con trỏ; `maxLength`.

## Bổ sung sau khi dùng thử
- Im lặng không kết thúc nghe ngay: nghe tiếp tới khoảng 1 phút không có chữ. Lỗi mạng được thử lại tối đa 3 lần liên tiếp.
- Thanh trạng thái trên ô chat cho biết bước đang chạy và thời gian từ đầu lượt (`busySince` từ bridge), và báo khi mất kết nối bridge.
