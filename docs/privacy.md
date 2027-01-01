# Dữ liệu khi sử dụng sidebar

Ngày đối chiếu mã nguồn ban đầu: 05/11/2026; bổ sung macOS ngày 07/11/2026. Tài liệu này mô tả bản cài cục bộ hiện tại; không phải xác nhận phê duyệt của Google, OpenAI, tổ chức quản lý tài khoản hoặc Chrome Web Store.

## Dữ liệu đi đâu

1. Extension lấy URL, tiêu đề và ID tab của notebook được chọn để ghép đúng phiên. Tin nhắn, file bạn chọn và thông tin notebook được gửi qua WebSocket đến bridge tại `127.0.0.1` trên máy bạn. Pairing key xác thực kết nối này; nó không phải token đăng nhập Google/OpenAI. Trên macOS/Linux, `npm run setup` và mỗi lần bridge khởi động đều đặt quyền chỉ chủ tài khoản đọc được cho key và `.state`; Windows dùng quyền sẵn có của thư mục.
2. Bridge dùng Google Colab MCP chạy cục bộ để thao tác notebook trong trình duyệt. Các cell được yêu cầu và output được chọn trở thành kết quả công cụ cho agent. Đọc notebook có thể đưa mã nguồn, dữ liệu hoặc bí mật xuất hiện trong các cell/output vào ngữ cảnh model.
3. Với Codex, bridge chuyển tin nhắn và kết quả công cụ cho Codex app-server. MCP server, plugin và app trong cấu hình Codex của bạn được tắt mỗi khi mở chat, không đổi cấu hình gốc; nếu không đọc được danh sách MCP, bridge không mở chat Codex. Với OpenCode, dữ liệu đi qua CLI tới provider/model bạn chọn và các endpoint, gateway hoặc plugin bạn đã cấu hình. Bridge không kiểm chứng chính sách dữ liệu của từng cấu hình OpenCode. Với Claude, dữ liệu đi qua Claude Code CLI trên máy tới Anthropic, hoặc tới gateway/dịch vụ cloud bạn đã cấu hình bằng biến môi trường. Với Antigravity, SDK chạy cục bộ trong persistent virtualenv `.state/venv-antigravity` và gửi nội dung chat, file đính kèm đã xử lý và kết quả công cụ tới Gemini API hoặc Vertex AI theo khóa/dự án bạn cấu hình; phiên hội thoại còn được SDK lưu trong `.state/workspace/antigravity/`.
4. Nhà cung cấp model xử lý dữ liệu theo loại tài khoản, hợp đồng và thiết lập riêng của bạn. Không mặc định rằng dữ liệu không được lưu, không dùng để huấn luyện, chỉ lưu trong một quốc gia hoặc được bao phủ bởi hợp đồng Workspace của Google.

Mã bridge/extension hiện tại không có endpoint telemetry của tác giả. Điều này không có nghĩa Codex CLI, OpenCode, Antigravity SDK, plugin, Google và nhà cung cấp model không tạo log hoặc thu thập dữ liệu riêng. Các kết nối tới dịch vụ bên ngoài do những thành phần đó quản lý.

## Nhập bằng giọng nói

Micro chỉ bật khi bạn bấm nút micro trong ô chat, và tắt khi bạn dừng, gửi, gõ phím, đổi chat, ẩn sidebar hoặc im lặng khoảng 1 phút. Trong lúc nghe, Chrome gửi âm thanh tới dịch vụ nhận giọng nói của Google để đổi thành chữ; việc xử lý theo chính sách của Google. Tiện ích và bridge không nhận, không lưu file âm thanh. Chữ nhận được nằm trong ô chat như bản nháp và chỉ được gửi tới nhà cung cấp AI khi bạn bấm gửi.

Quyền micro thuộc về tiện ích trong Chrome. Thu hồi tại phần cài đặt trang của tiện ích trong Chrome.

## File đính kèm

Ảnh hợp lệ được chuyển dưới dạng ảnh tới model. Các file khác được trích xuất thành bản xem trước văn bản có giới hạn; ZIP gồm danh sách file và một số trích đoạn. Notebook đính kèm bỏ output và ảnh nhúng khỏi bản xem trước. Không chạy code, macro hoặc nội dung file để trích xuất.

File được xử lý trong RAM/worker, không có bước lưu nguyên bản file đính kèm xuống đĩa trong mã bridge. Lịch sử bridge vẫn lưu tên và dung lượng file. CLI và provider có thể lưu ngữ cảnh đã nhận, bao gồm ảnh hoặc nội dung trích xuất; bộ nhớ ảo, crash dump và công cụ sao lưu của hệ điều hành nằm ngoài kiểm soát của bridge.

## Chat trong dự án

Đường dẫn thư mục được lưu cùng tab chat. Công cụ của sidebar có thể liệt kê và đọc file văn bản trong thư mục đó. Nội dung file Codex hoặc Claude đọc được có thể đi vào ngữ cảnh model. Dữ liệu riêng của bridge và các đích liên kết nằm ngoài thư mục đã chọn bị chặn. Không nhận thư mục gốc `/`, thư mục home, thư mục cha của home hoặc thư mục chứa thông tin đăng nhập (như `~/.ssh`, `~/.aws`, `~/.codex`; trừ worktree trong `.codex/worktrees`) làm dự án. File có khả năng chứa bí mật (`.env`, `*.env` và biến thể trừ đuôi `.example`/`.sample`/`.template`, `.envrc`, khóa `*.pem`/`*.key`/`*.p12`/`*.pfx`/`*.jks`/`*.keystore`/`*.ppk`/`id_rsa*`/`id_dsa*`/`id_ed25519*`/`id_ecdsa*`, `*.tfvars`, `*.tfstate`, `kaggle.json`, `token.json`, `client_secret*.json`, `*firebase-adminsdk*.json`, `credentials`, `token`, `kubeconfig`, `secrets.py`, file cấu hình MCP (`.mcp.json`, `mcp.json`, `mcp_config.json`, `.claude.json`), `secrets.*`/`credentials.*` dạng cấu hình, `service-account*.json`, `.netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, `.pgpass`, `.htpasswd`, nội dung trong `.ssh`/`.aws`/`.gnupg`/`.codex`/`.kube`/`.docker`/`.azure`/`.gcloud`/`.config/gh`/`.config/gcloud`/`.config/op`/`.git`, và `.claude/settings.json`/`.claude/settings.local.json`) bị từ chối đọc, cũng như mọi file có khóa riêng dạng PEM; liệt kê tên file vẫn hoạt động. Trong các file còn lại, token theo định dạng đã biết, mật khẩu trong URL và giá trị gán cho tên như `password`, `api_key`, `token` được thay bằng `[đã ẩn bí mật]` trước khi rời máy; phần còn lại của file vẫn đọc được. Mọi chuỗi gán cho tên như `password` đều bị che, kể cả nhãn giao diện trong file dịch. Quy tắc này không nhận ra được mọi bí mật, ví dụ khóa có định dạng lạ gán cho một tên bình thường. Trợ lý có thể ghi nội dung đã đọc vào cell mà không cần bật **Cho phép chạy cell**, nên không gắn thư mục nhạy cảm khi làm việc với notebook của người lạ.

Kho lịch sử của Claude Code (`~/.claude/projects/`, `~/.claude/history.jsonl`) và `settings.json` trong `~/.claude` cũng bị chặn với công cụ đọc file.

Danh sách Codex gồm cả chat tạo bằng tài khoản Codex khác trên máy này; khi bạn chọn chat như vậy, sidebar hiện cảnh báo. Mở chat đó và nhắn tiếp sẽ gửi phần nội dung được chép bằng tài khoản đang đăng nhập. Khi bạn chọn một chat Codex đã có, sidebar lưu bản sao của văn bản gần đây từ tối đa 12 lượt hoàn tất, tối đa 48.000 ký tự. File đính kèm, output công cụ và lượt đang chạy được bỏ qua. Bản sao được đưa vào ngữ cảnh khi bạn gửi tin nhắn đầu tiên trong tab mới.

Với Claude, bridge đọc trực tiếp file phiên của thư mục đã chọn trong `~/.claude/projects/` (hoặc `CLAUDE_CONFIG_DIR`) để lấy tiêu đề và tin nhắn, với cùng giới hạn trên. Bridge chỉ đọc khi bạn mở khung dự án ở tab Claude và không sửa các file này. File phiên không ghi tài khoản đã tạo ra nó; khi bạn nhắn tiếp, phần được chép được gửi bằng tài khoản Claude đang đăng nhập. Khi chuyển tiếp chat hoặc mở chat trong Claude desktop, bridge cũng đọc hoặc kiểm tra file phiên của chính chat đó.

Chat dự án của Claude chạy trong thư mục dự án, nên đường dẫn thư mục được gửi tới Anthropic và Claude Code lưu phiên theo thư mục đó, kèm tên nhánh Git. Bridge không ghi file nào của mình vào dự án. Mỗi phiên được đặt tên theo notebook và tin nhắn đầu tiên; tên này nằm trong file phiên trên máy. Chat dự án tạo trước khi có cách chạy này được Claude Code chép thành phiên mới theo thư mục dự án khi bạn nhắn tiếp, và phiên cũ vẫn còn trong `~/.claude/projects/`.

Nút **Mở chat trong Claude desktop** chỉ chuyển mã phiên cho ứng dụng trên cùng máy. Từ đó ứng dụng đọc toàn bộ phiên, gồm cả output notebook, và làm việc theo công cụ, cấu hình và quyền của riêng nó; các giới hạn đọc file của sidebar không còn áp dụng. Cân nhắc trước khi mở chat từng đọc notebook của người lạ.

## Dữ liệu trên máy

- `.state/sessions/`, `.state/chats/`, danh mục và bản sao lịch sử cũ lưu nội dung chat, lựa chọn model, liên kết notebook và thông tin phiên. Ẩn một tab chat chỉ xóa tab khỏi sidebar; file lịch sử trên máy và thread Codex vẫn được giữ. Bridge giữ tối đa 300 mục lịch sử cho mỗi chat, nhưng chat cũ và bản sao không có lịch tự hết hạn.
- Khi chọn một nhà cung cấp ở dòng **Tiếp tục bằng**, bridge lưu thêm các trang ngữ cảnh chuyển tiếp vào file lịch sử của tab nhận. Chúng có thể chứa tin nhắn, nội dung văn bản tệp đính kèm, đầu vào và kết quả công cụ từ transcript nguồn cùng nhật ký notebook. Bản tóm gọn các tin gần nhất được nạp vào nhà cung cấp nhận khi gửi tin nhắn tiếp theo; nhà cung cấp có thể đọc các trang qua hai công cụ chỉ đọc `handoff_search` và `handoff_read`. Không đọc riêng kho thông tin xác thực hoặc suy luận nội bộ của model; văn bản do người dùng hoặc công cụ tạo vẫn có thể chứa dữ liệu nhạy cảm.
- `.state/bridge.log` và `.previous` có log khởi động/lỗi, cùng tên notebook, giờ và lý do của mỗi lần kết nối hoặc ngắt. Thông báo lỗi từ tiến trình phụ có thể chứa dữ liệu; kiểm tra và che thông tin trước khi chia sẻ log.
- Codex, OpenCode, Claude Code và Antigravity có kho lịch sử, cấu hình, thông tin xác thực và log riêng (Claude Code: `~/.claude/projects/`). Bridge hỏi CLI Claude về gói tài khoản và danh sách model, không gửi email tài khoản tới sidebar. Xóa lịch sử bridge không xóa các kho này hay dữ liệu tại provider.
- Pairing key nằm trong `.state/config.json` và `extension/local-config.js`. Phiên Google nằm trong trình duyệt; bridge không có chức năng xuất cookie Google. Cài tự khởi động đọc metadata extension trong Chrome để tìm ID, không lấy cookie đăng nhập.
- Các file lịch sử của bridge là JSON, không được bridge mã hóa ở tầng ứng dụng. Quyền truy cập và mã hóa ổ đĩa do hệ điều hành/người quản trị quản lý; không coi `.gitignore` là biện pháp bảo vệ khỏi người có quyền đọc máy.
- Trên macOS, bộ cài tạo wrapper chứa PATH lúc cài và các biến đường dẫn `CODEX_BINARY`, `UV_BINARY`, `UVX_BINARY`, `COLAB_PYTHON_BINARY`, `ANTIGRAVITY_PYTHON_BINARY`, `OPENCODE_BINARY`, `CLAUDE_BINARY` nếu được đặt. Đây là đường dẫn công cụ, không phải nơi lưu token. Đăng ký Native Messaging trong thư mục Library của tài khoản hiện tại; không sửa cookie hoặc đăng nhập Google. Không chia sẻ wrapper nếu các đường dẫn trong đó chứa thông tin riêng.
- Tùy chọn tự khởi động lưu trong `chrome.storage.local`; trạng thái dừng tạm dùng `chrome.storage.session`. Bản nháp và file đang chọn nằm trong RAM của sidebar.

## Quyền sử dụng và xóa

Chỉ gửi mã nguồn/dữ liệu mà bạn có quyền cung cấp cho provider đã chọn. Với dữ liệu của công ty, trường học hoặc người khác, phải tuân thủ quy định của tổ chức, quyền riêng tư và quyền sở hữu nội dung. Quyền mở notebook trên Google Drive không tự cấp quyền đưa nội dung đó sang mọi dịch vụ AI.

Để xóa lịch sử bridge, dừng bridge và đóng sidebar trước, rồi quản lý các file lịch sử và bản sao trong `.state/`. Giữ riêng cấu hình ghép cặp nếu muốn dùng lại bản cài. Dùng chức năng quản lý dữ liệu của Codex/OpenCode/Antigravity/provider để xử lý bản sao ở các nơi đó. Gỡ extension hoặc gỡ autostart không tự xóa `.state/` hay lịch sử của CLI. Không xóa dữ liệu chẩn đoán đang cần cho kháng nghị trước khi đã lưu bản sao phù hợp.

## Phát hành trên Chrome Web Store

Luồng cài hiện tại là **Load unpacked**. Nếu xuất bản trên Store, nhà phát hành phải bổ sung thông tin liên hệ thật, URL chính sách riêng tư, khai báo dữ liệu trong Developer Dashboard và các disclosure/consent cần thiết trong giao diện. README này không thay thế yêu cầu đó. Việc lưu dữ liệu cục bộ và chuyển dữ liệu cho ứng dụng native không tự chứng nhận toàn bộ quy trình phù hợp với Store.

Nguồn: [Chrome Web Store User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), đặc biệt phần dữ liệu người dùng, disclosure và truyền dữ liệu giữa extension với ứng dụng trên cùng máy.
