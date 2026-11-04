# Codex for Colab

Chat với Codex ngay bên cạnh notebook Google Colab. Sidebar là một tiện ích Chrome. Nó kết nối với bridge chạy trên máy bạn, và bridge dùng tài khoản ChatGPT đã đăng nhập trong Codex CLI để đọc, sửa hoặc chạy cell theo yêu cầu.

## Cài lần đầu trên Windows

### 1. Chuẩn bị công cụ

- **Google Chrome 116 trở lên.** Dùng cùng một hồ sơ Chrome để cài tiện ích và mở notebook.
- **Node.js 22.13 trở lên.** Chọn bản LTS và cài bằng Windows Installer. npm đi kèm Node.js. [Tải Node.js](https://nodejs.org/en/download)
- **Git for Windows.** Git dùng để tải mã nguồn dự án và giúp `uvx` tải Colab MCP ở lần kết nối đầu tiên. [Tải Git for Windows](https://git-scm.com/install/windows)

Mở **PowerShell**. Chỉ chạy lệnh cài của công cụ bạn còn thiếu. [Cài uv trên Windows](https://docs.astral.sh/uv/getting-started/installation/#winget) · [Bộ cài Codex CLI](https://learn.chatgpt.com/docs/config-file/environment-variables#installer-variables)

```powershell
winget install --id astral-sh.uv -e
irm https://chatgpt.com/codex/install.ps1 | iex
```

Mở lại PowerShell để nhận PATH mới rồi kiểm tra các lệnh sau đều in ra phiên bản.

```powershell
node --version
npm.cmd --version
git --version
uvx --version
codex --version
```

### 2. Đăng nhập Codex trên máy bạn

```powershell
codex login
codex login status
```

Sau lệnh đầu tiên, hoàn tất đăng nhập ChatGPT trong trình duyệt rồi quay lại PowerShell để kiểm tra trạng thái. Nếu máy đã đăng nhập đúng tài khoản, chỉ cần chạy `codex login status`. Bridge dùng phiên đăng nhập này nên bạn có thể để trống API key và bỏ qua bước `codex mcp add`. [Tài liệu đăng nhập Codex CLI](https://learn.chatgpt.com/docs/cli/reference#codex-login)

### 3. Tải dự án và chạy bridge

Trong PowerShell, chuyển đến thư mục bạn muốn lưu dự án, rồi chạy:

```powershell
git clone https://github.com/bachkhmt/AI_for_Colab.git
cd AI_for_Colab
```

Nếu đã tải qua **Code → Download ZIP** trên GitHub, giải nén trước rồi mở PowerShell tại thư mục chứa `package.json`.

```powershell
npm.cmd ci
npm.cmd run setup
npm.cmd start
```

`npm.cmd run setup` tạo khóa kết nối riêng cho máy và in đường dẫn thư mục `extension` cần chọn ở bước sau. Khi thấy **Colab Codex Sidebar ready**, giữ cửa sổ PowerShell mở để bridge tiếp tục chạy. Trên Windows, `npm.cmd` cũng chạy được khi PowerShell chặn `npm.ps1`.

### 4. Nạp tiện ích vào Chrome

1. Nhập `chrome://extensions/` vào thanh địa chỉ Chrome.
2. Bật **Developer mode / Chế độ dành cho nhà phát triển**.
3. Bấm **Load unpacked / Tải tiện ích đã giải nén**.
4. Chọn thư mục **`AI_for_Colab/extension`**. Đây là thư mục có file `manifest.json`. Sau khi nạp thành công, Chrome sẽ hiện thẻ **Codex for Colab**. [Hướng dẫn nạp tiện ích của Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

### 5. Mở sidebar và thử đọc notebook

1. Mở một notebook tại `colab.research.google.com`. Để thử lần đầu, dùng notebook có sẵn ít nhất một cell.
2. Bấm **mảnh ghép 🧩 trên thanh công cụ Chrome**, rồi chọn **Codex for Colab**. Có thể bấm ghim để lần sau mở trực tiếp từ thanh công cụ. Mục này nằm trong menu tiện ích của Chrome.
3. Trong sidebar, kiểm tra góc dưới hiện **Local** và **ChatGPT**. Sau đó bấm **Kết nối notebook**. Tab Colab có thể tải lại và lần đầu có thể mất thêm thời gian để tải Colab MCP.
4. Nếu Colab hiện **Connect to a local Colab MCP server**, chọn **Connect**. Nếu Chrome hỏi quyền truy cập mạng cục bộ cho Colab, chọn **Allow / Cho phép**.
5. Khi sidebar báo **Đã kết nối**, gửi thử: “Đọc notebook này và tóm tắt các cell. Đừng sửa hoặc chạy cell nào.”

## Dùng hằng ngày

- Mở [Start Codex Sidebar.cmd](Start%20Codex%20Sidebar.cmd) để chạy bridge, sau đó mở notebook và sidebar. Để dừng bridge, nhấn **Ctrl+C** trong cửa sổ đang chạy hoặc mở [Stop Codex Sidebar.cmd](Stop%20Codex%20Sidebar.cmd).
- Bấm tên **model + effort** cạnh nút gửi để đổi model hoặc chọn mức effort bằng thanh trượt. Nút ↻ đưa effort về mặc định của model.
- Trong luồng chat, nhóm **Đang làm việc / Đã làm việc** hiển thị các công cụ đang chạy, kết quả hoàn tất hoặc lỗi và thời gian thực hiện. Bấm tiêu đề nhóm để mở hoặc thu gọn. Các sự kiện công cụ do app-server phát ra được hiển thị theo hoạt động thực tế. [Sự kiện app-server](https://learn.chatgpt.com/docs/app-server#events)
- Dấu **+** trong ô chat dùng để đính kèm file. Bạn cũng có thể kéo thả file hoặc dán ảnh. Tối đa **5 file, tổng 10 MB**. Hỗ trợ ảnh, PDF, DOCX, CSV, JSON, notebook và các định dạng mã nguồn thông dụng. Với ZIP, Codex nhận danh sách và trích đoạn từ một số file văn bản bên trong. File đính kèm đi vào cuộc chat Codex.
- **Cho phép chạy cell** mặc định tắt. Tùy chọn này kiểm soát việc chạy code. Nếu chỉ muốn đọc, hãy ghi rõ “đừng sửa hoặc chạy cell” trong yêu cầu. **Dừng** ngắt lượt Codex. Nếu cell đã bắt đầu chạy, dùng nút dừng của Colab để ngắt cell.
- Dấu **+** ở đầu sidebar bắt đầu chat mới. Chat, model và lịch sử được lưu riêng theo URL notebook trên máy đang chạy bridge.
- Khi đọc tổng quan, Codex bắt đầu với tối đa 10 cell, chưa lấy output, rồi đọc tiếp khi cần. Output dài hoặc hình ảnh có thể làm phản hồi lớn, chỉ yêu cầu output của những cell cần xem.
- Nếu đọc cell không phản hồi sau khoảng 20 giây, bridge ngắt worker bị treo để tránh các lượt chờ nối tiếp. Bấm **Kết nối notebook** rồi gửi lại yêu cầu. Thao tác sửa/chạy bị timeout có thể đã hoàn tất trên Colab, kiểm tra notebook trước khi lặp lại.

Sidebar mở 50 tin nhắn gần nhất. Cuộn lên và bấm **Xem tin nhắn trước** để tải thêm, trong phạm vi 300 tin nhắn được giữ cho mỗi notebook. Bản nháp và file đang chọn được giữ riêng khi chuyển notebook trong cùng một phiên sidebar. Khi đóng hoặc tải lại sidebar, bản nháp trong RAM sẽ kết thúc.

Lịch sử hoạt động được lưu cùng chat, mỗi nhóm giữ tối đa 100 hoạt động gần nhất. Lượt bị ngắt sẽ hiển thị **Đã dừng**, công cụ lỗi được đánh dấu riêng. Nhật ký chỉ ghi tên hoạt động và mô tả ngắn, công cụ notebook ghi tên và phạm vi cell khi có.

Sidebar cập nhật từng dòng hoạt động thay đổi và giữ nguyên các khối code đã hoàn tất khi phần giải thích tiếp tục được viết. Nhóm đang thu gọn chỉ cập nhật phần tiêu đề; danh sách sẽ cập nhật khi mở lại. Bridge và tiện ích mới truyền phần thay đổi của nhật ký; nếu thiếu sự kiện, sidebar đọc lại trạng thái hiện tại. Tiện ích cũ vẫn nhận bản đầy đủ.

Bridge nạp lịch sử khi bạn mở notebook và giữ tối đa 5 lịch sử không hoạt động trong RAM. Phiên đang mở, đang xử lý hoặc chưa lưu được giữ lại. PDF, DOCX, ZIP và file từ 256 KB được trích xuất trong worker riêng: một tác vụ chạy, tối đa 4 tác vụ chờ, timeout 30 giây. Khi hàng đợi đầy hoặc đọc lỗi, sidebar báo lỗi để bạn gửi lại; không tự chạy lại công cụ notebook.

Khi đính kèm `.ipynb`, bản xem trước lấy nội dung cell code, Markdown và raw theo thứ tự, bỏ output và dữ liệu ảnh nhúng. Mỗi cell có giới hạn 2.000 ký tự, tổng phần xem trước tối đa 12.000 ký tự. Thông tin đi kèm cho biết bản xem trước có bị cắt hay không.

## Dùng chung notebook với teammate

Mỗi người cài tiện ích, chạy bridge và đăng nhập Codex trên máy của mình. Tài khoản Google trên tab Colab quyết định quyền truy cập notebook. Tài khoản ChatGPT đăng nhập trong Codex CLI trên từng máy quyết định phiên Codex mà sidebar sử dụng.

Nếu nhiều người mở cùng một notebook, các chỉnh sửa có thể xuất hiện trong notebook chung. Mỗi bridge lưu lịch sử chat cục bộ trong `.state/sessions/`, mỗi notebook một file, với danh mục `.state/sessions-index.json`. Bản cũ `.state/sessions.json` tự được chuyển đổi khi bridge khởi động và được giữ nguyên làm bản phục hồi. Sau khi nâng cấp, hãy sao lưu cả thư mục `.state/`; file cũ không nhận các tin nhắn mới. Giữ riêng thư mục `.state/` và file `extension/local-config.js` vì chúng chứa dữ liệu phiên hoặc khóa kết nối cục bộ.

Lưu lịch sử chat trên máy và lưu nội dung notebook lên Google Drive là hai việc riêng. Trước khi reload notebook sau khi tạo/sửa cell, kiểm tra Colab báo đã lưu; có thể bấm **Ctrl+S** trong vùng notebook. Các tối ưu này không bổ sung xác nhận lưu Drive.

## Cập nhật và xử lý lỗi

Trước khi cập nhật, dừng bridge bằng **Ctrl+C**. Nếu cài bằng Git, chạy `git pull --ff-only` trong thư mục dự án. Nếu dùng ZIP, tải và giải nén bản mới. Trong thư mục đã cập nhật, chạy `npm.cmd ci`, `npm.cmd run setup` và `npm.cmd start`. Sau đó vào `chrome://extensions/` và bấm **Reload / Tải lại** trên thẻ **Codex for Colab**. Nếu đã chuyển thư mục dự án, dùng **Load unpacked** để chọn thư mục `extension` mới.

| Hiện tượng | Cách xử lý |
| --- | --- |
| Sidebar báo **Offline** | Mở bridge, kiểm tra có dòng **Colab Codex Sidebar ready**, rồi bấm **⚙ → Kết nối lại**. |
| Sidebar báo **Chưa đăng nhập** | Chạy `codex login` và `codex login status`, sau đó khởi động lại bridge. |
| Sidebar báo thiếu cấu hình hoặc sai khóa ghép cặp | Chạy `npm.cmd run setup` trong đúng thư mục dự án, rồi tải lại tiện ích. |
| Có **Local** nhưng notebook chưa kết nối | Bấm **Kết nối notebook** và xem Colab có đang chờ xác nhận **Connect** không. Nếu kết nối hết thời gian, chọn **⚙ → Quyền kết nối Colab**, đặt **Local network access / Loopback network** thành **Allow** cho Colab, rồi thử lại. |
| Chrome không thấy **Codex for Colab** | Kiểm tra thẻ tiện ích đã bật trong `chrome://extensions/` của hồ sơ đang dùng. Mở notebook Colab trước khi bấm biểu tượng tiện ích. |
| Bridge không tìm được `codex` hoặc `uvx` | Mở lại PowerShell và kiểm tra bằng `where.exe codex.exe` và `where.exe uvx.exe`. Nếu dùng vị trí cài riêng, đặt `CODEX_BINARY` hoặc `UVX_BINARY` thành đường dẫn đầy đủ tới file `.exe` trong PowerShell trước khi chạy bridge. |

## Kiến trúc và kiểm thử

Chrome Side Panel → bridge WebSocket cục bộ tại `127.0.0.1:8766` → Codex app-server → Google Colab MCP → notebook đang kết nối. [Codex app-server](https://learn.chatgpt.com/docs/app-server) · [Google Colab MCP](https://github.com/googlecolab/colab-mcp)

- `npm test` kiểm tra khóa notebook, cách ly phiên, quyền chạy cell, phân trang lịch sử, lưu dữ liệu, timeout và giao diện trên Chromium. Cài trình duyệt kiểm thử lần đầu bằng `npx playwright install chromium`.
- `npm run test:live -- --turn` thử app-server và Colab MCP thật với notebook giả lập. Lệnh dùng một lượt Codex.
- `node scripts/smoke-timeout.mjs` thử worker Python thật với một notebook giả không phản hồi và một notebook giả vẫn hoạt động; không dùng lượt Codex hay chạy cell.
- `npm run test:ui` thử tiện ích trên Chromium. Thêm `-- --colab` để đọc notebook trống công khai trên Colab thật. Cài trình duyệt kiểm thử bằng `npx playwright install chromium`. Dừng bridge trước vì bài kiểm thử dùng cùng cổng.
- `npm run test:colab` thử kết nối với notebook trống công khai trong hồ sơ Chromium sạch.
- `npm run bench:sidebar -- optimized` đo dữ liệu nhật ký truyền qua bridge, tái sử dụng DOM và số lần tô màu code.
- `npm run bench:storage` thử 20 notebook × 300 tin nhắn qua 2.020 lần mở; đo RAM, giới hạn cache và lượng ghi khi lưu một notebook.
- `npm run bench:attachments -- baseline` đo trích xuất PDF trên luồng chính; thay `baseline` bằng `optimized` để đo worker. Không gọi model hoặc dùng file người dùng.
- `npm run package` tạo bản ZIP tại `dist/colab-codex-sidebar.zip`.

Xem [báo cáo hiệu năng](docs/performance.md) để biết bộ dữ liệu, kết quả và giới hạn phép đo.
