# Tự khởi động bridge khi mở sidebar

## Hành vi

Sidebar thử kết nối bridge có sẵn trước. Khi mở sidebar mà bridge chưa chạy và **Tự khởi động bridge** đang bật, sidebar gọi Native Messaging để mở bridge ngầm. Nếu tiến trình bridge bị ngắt khi sidebar vẫn mở, lần kết nối lại cũng gọi bộ khởi động khi cần. Không gọi bộ khởi động trong service worker lúc Chrome khởi động, khi cài/Reload extension hoặc khi chỉ đổi tab.

Bridge có sẵn được xác thực bằng pairing key trước khi dùng lại, đồng thời kiểm tra đúng bản cài. Mở nhiều sidebar không tạo nhiều bridge. Một khóa khởi động điều phối các yêu cầu đồng thời; khóa tiến trình tại server ngăn hai bản cùng ghi lịch sử. Khi bấm Khởi động ngay sau Dừng, bộ khởi động chờ phiên cũ đóng và nhả khóa trước khi mở phiên mới.

**Tự khởi động bridge** lưu trong `chrome.storage.local`, áp dụng theo hồ sơ Chrome. Tắt không dừng bridge đang chạy. **Khởi động bridge** là thao tác chủ động nên dùng được cả khi công tắc tắt.

**Dừng bridge** lưu trạng thái dừng tạm trong `chrome.storage.session`, phát thông báo cho mọi sidebar rồi dừng sau khi ghi lịch sử. Các sidebar còn mở không tự bật lại do timer kết nối. Mở sidebar mới trong cùng phiên Chrome cũng giữ trạng thái dừng. Bấm Khởi động/Kết nối lại để bỏ dừng tạm; khởi động lại Chrome, Reload/cập nhật hoặc tắt extension sẽ xóa vùng session. Muốn giữ tắt qua các phiên, dùng công tắc tự khởi động. [Vòng đời storage.session](https://developer.chrome.com/docs/extensions/reference/api/storage#session)

Trạng thái dừng chủ động có thêm dấu `bridgeStopSource: "sidebar"`. Các dấu dừng cũ không có nguồn được xóa một lần khi tải sidebar, vì bản cũ có thể ghi nhầm thao tác bảo trì thành yêu cầu dừng của người dùng. Bật lại công tắc **Tự khởi động bridge** cũng bỏ dừng tạm và mở bridge nếu đang offline.

Khi cập nhật mã nguồn, dùng `npm.cmd run restart:bridge` để khởi động lại mà không ghi trạng thái dừng chủ động. Server phát lý do `restart`, các sidebar tự kết nối lại và dùng chung tiến trình mới. Bấm **Dừng bridge** hoặc chạy lệnh dừng thủ công vẫn phát lý do `user` và giữ nguyên hành vi dừng chủ động. Khởi động lại bị từ chối khi đang có tác vụ, giống quy tắc của nút Dừng.

Server từ chối Dừng nếu bất kỳ notebook nào còn lượt chạy, đang chuẩn bị gửi hoặc đang kết nối/tải lịch sử. Nút Dừng trong ô chat vẫn chỉ ngắt lượt trả lời; nút Dừng bridge trong Thiết lập dừng dịch vụ dùng chung trên máy.

Bridge tự mở tự dừng sau khoảng 2 phút không có sidebar, không có tác vụ và không có dữ liệu đang/chờ ghi. Bridge chạy thủ công tiếp tục giữ vòng đời thủ công. Tự khởi động chỉ mở dịch vụ; không gửi prompt, chạy cell hay tự kết nối notebook Colab.

## Cài đặt và gỡ

### macOS

Sau khi nạp extension vào Chrome, chạy `npm run install:autostart` trong Terminal tại thư mục dự án, rồi Reload tiện ích. Nếu không dò được ID, dùng lệnh có ID từ nút **Chép lệnh cài đặt** trong sidebar. Bộ cài tạo `.state/native-host.sh` có quyền `0700`, dùng Node và script host theo đường dẫn tuyệt đối, giữ nguyên đối số của Chrome. PATH lúc cài và các biến đường dẫn CLI tùy chỉnh được lưu trong wrapper với trích dẫn shell; không chạy cấu hình shell hay nhận câu lệnh từ web page.

Đăng ký bằng liên kết tới `.state/native-host.json` trong `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`, cùng vị trí tương ứng của Chromium và Google/ChromeForTesting. Không cần `sudo`, không tạo Login Item/LaunchAgent, không tự mở bridge khi đăng nhập máy. Chỉ hỗ trợ các thư mục dữ liệu mặc định; `--user-data-dir` tùy chỉnh cần đăng ký theo [vị trí host của Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-location).

`npm run uninstall:autostart` chỉ gỡ liên kết còn trỏ đúng bản cài này, hoặc manifest JSON thông thường có đúng tên/type host và đường dẫn wrapper của checkout này. File/liên kết của checkout hay installer khác được giữ nguyên; bộ cài từ chối ghi đè chúng. Khi cài lại, manifest thông thường có đúng wrapper và danh sách origin được giữ nguyên. Nếu ID đã đổi, gỡ đăng ký của checkout này trước rồi cài lại. Đường dẫn trên Mac được so sánh phân biệt hoa/thường để không nhầm hai checkout trên volume phân biệt hoa/thường. Cài lại khi di chuyển dự án, Node hoặc CLI. Các vị trí CLI và cách chỉ định `CODEX_BINARY`/`UVX_BINARY`/`OPENCODE_BINARY` được mô tả trong [hướng dẫn cài đặt](installation.md#đường-dẫn-công-cụ-tùy-chỉnh).

Trên Mac, thay các lệnh `npm.cmd` bên dưới bằng `npm`; dùng `npm run restart:bridge` khi cập nhật. Native host chạy với quyền tài khoản macOS hiện tại. Các giới hạn origin/action, xác thực, vòng đời bridge và quyền chạy cell áp dụng giống Windows.

### Windows

`Install Bridge Autostart.cmd` hoặc `npm.cmd run install:autostart` tạo hai file riêng trên máy:

- `.state/native-host.cmd`: chạy đúng Node hiện tại và đúng `bridge/native-host.mjs` của thư mục dự án.
- `.state/native-host.json`: manifest của host `com.bachkhmt.colab_codex_sidebar`, chứa danh sách ID tiện ích được phép gọi.

Bộ cài dò ID từ metadata đường dẫn của tiện ích trong hồ sơ Chrome/Chromium. Không xuất nội dung hồ sơ hoặc đăng nhập. Có thể dùng `--extension-id <ID>`; sidebar có nút chép lệnh cài chứa đúng ID. Đăng ký nằm dưới `HKCU\Software\Google\Chrome\NativeMessagingHosts`, không cần Administrator, không dùng Windows Startup hay Scheduled Tasks. [Cơ chế của Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)

`Uninstall Bridge Autostart.cmd` hoặc `npm.cmd run uninstall:autostart` chỉ gỡ đăng ký nếu nó vẫn trỏ tới thư mục dự án này; không gỡ đăng ký của bản cài đã chuyển sang thư mục khác. Không xóa `.state`, lịch sử, khóa ghép cặp hoặc phiên đăng nhập Codex. Không dừng tiến trình bridge đang chạy. Sau khi gỡ, vẫn có thể chạy bridge thủ công.

Nếu di chuyển thư mục dự án, cài Node ở chỗ mới hoặc ID extension đổi, cài lại. Mỗi tài khoản Windows/máy của teammate cần bộ cài riêng. Tài khoản Google chứa notebook không đổi tài khoản Codex được sử dụng trên máy đó.

## Giới hạn quyền và dữ liệu

- Chỉ nhận đúng origin `chrome-extension://<ID>/` đã đăng ký; không dùng wildcard và không có API chuyển tiếp từ web page/content script.
- Giao thức native chỉ chấp nhận một trường `action` với `start`, `status` hoặc `stop`. Từ chối trường bổ sung như `command`, `path`, `args` hoặc môi trường thực thi. Không nhận lệnh từ chat để chạy shell.
- Bridge con dùng đường dẫn cố định, spawn không qua shell, `windowsHide: true`; không nâng quyền. Host native vẫn là mã chạy với quyền tài khoản Windows hiện tại, nên cần bảo vệ thư mục mã nguồn và các file cài trên máy.
- Kết nối control xác thực pairing key trước khi lấy trạng thái hoặc dừng. Một HTTP health response không đủ để coi listener trên cổng là đúng bridge. Sai khóa/bản cài không dẫn đến tự mở thêm tiến trình.
- Dữ liệu native giới hạn 64 KiB; phản hồi không chứa pairing key, API key hoặc token đăng nhập. Log bridge nằm trong `.state/bridge.log`; lúc mở bridge mới, log cũ lớn hơn 1 MiB được xoay vòng, giữ một bản `.previous`. Bộ khởi động không ghi pairing key vào log.
- Thêm quyền `nativeMessaging` cho extension. Đây là cơ chế mở chương trình cục bộ đã đăng ký, không thay thế các giới hạn đọc/sửa/chạy cell và quyền notebook hiện có.

## Kiểm thử

```powershell
npm.cmd test
npm.cmd run test:autostart
npm.cmd run test:ui
npm.cmd run package
```

Unit/browser/server integration bao phủ frame native phân mảnh/hỏng/quá lớn, allowlist origin và action, khóa đồng thời/chủ cũ đã chết, khởi động trùng, khởi động lại ngay sau dừng, xác thực sai khóa/bản cài, từ chối dừng khi notebook khác chuẩn bị lượt, tự dừng/giữ phiên đang chạy, công tắc được lưu và đồng bộ, dừng không tự bật lại, thiếu bộ khởi động và giữ đường chạy thủ công.

Smoke trên Windows dùng Chromium và extension thật, gọi host native đã đăng ký trong HKCU để mở bridge ngầm. Kiểm tra Chrome mở lên chưa chạy bridge; mở sidebar mới chạy; hai sidebar dùng cùng instance; Dừng tác động toàn bộ; mở lại vẫn dừng; Khởi động chủ động vẫn hoạt động khi công tắc tắt. Smoke này không bind notebook hoặc gửi lượt model.

Đợt kiểm tra ngày 05/11/2026: **120 test đạt, không bỏ qua test**. Bổ sung hồi phục sau bảo trì, tự mở lại sau khi tiến trình bị ngắt, xóa trạng thái dừng cũ, bật lại công tắc và adapter OpenCode v2. Smoke tự khởi động dùng Chromium + native host Windows thật; smoke chat dùng Codex thật với notebook giả lập; smoke OpenCode dùng CLI v2 thật với model và notebook giả lập trên localhost. Kiểm tra khóa ghi dùng hai Codex app-server thật. Không thao tác notebook thật của người dùng.

Giao diện kiểm tra ở 320/390/600 px, sáng/tối, ảnh nằm trong `test-results/sidebar-autostart-*.png`. Hướng app `framed-sheet`, seed `1027715815`, giữ palette emerald và typography hiện tại; chỉ thêm một hàng công tắc cùng các hành động trong Thiết lập, không đổi bố cục chat. Câu hỏi chính của khu vực này: bridge đang dùng có thể khởi động/dừng theo ý người dùng hay không. Không dùng số liệu giả hoặc đổi màu code.

Inspector trên snapshot DOM thật không có lỗi đo được. Một cảnh báo về tỷ lệ chữ dưới 13 px được giữ có chủ đích: phần mô tả phụ, trạng thái và trợ giúp dùng 12 px đồng bộ với sidebar hiện tại; nhãn điều khiển dùng 13 px, nội dung chat 14 px. Ở sidebar hẹp, Khởi động và Kết nối lại hiển thị theo trạng thái để tránh lặp hành động và xuống hàng không cần thiết.
