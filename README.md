# Codex for Colab

Chat với trợ lý AI ngay bên cạnh notebook Google Colab. Sidebar là một tiện ích Chrome kết nối với bridge chạy trên máy bạn để đọc, sửa hoặc chạy cell theo yêu cầu. **Codex vẫn là backend mặc định**, dùng tài khoản ChatGPT đã đăng nhập trong Codex CLI. Bạn có thể chuyển sang **Claude** (chạy Claude Code trên máy), **OpenCode** hoặc **Antigravity** trong bộ chọn model.

## Cài đặt và cập nhật trên macOS

Cần **Chrome 116+**, **Node.js 22.13+**, Git, `uv` và Codex CLI. Nếu đã cài Homebrew, có thể cài Node và uv bằng `brew install node@22 uv`; bảo đảm `node`, `npm`, `git`, `uv` và `codex` chạy được trong Terminal. Đăng nhập Codex bằng `codex login` nếu chưa đăng nhập. Không dùng các file `.cmd` trên Mac.

Tại thư mục dự án chứa `package.json`, chạy:

```sh
git pull --ff-only
npm ci
npm run setup
npm start
```

Nếu bridge đang chạy từ phiên trước, đợi lượt chat kết thúc rồi dùng `npm run restart:bridge` thay cho `npm start`. Nạp thư mục `extension` bằng **Load unpacked** tại `chrome://extensions`; nếu đã nạp, bấm **Reload / Tải lại** sau mỗi lần cập nhật.

Để Chrome tự mở bridge khi bạn mở sidebar, nạp tiện ích trước rồi chạy:

```sh
npm run install:autostart
```

Nếu không dò được ID, trong sidebar mở **Thiết lập → Cài tự khởi động lần đầu → Chép lệnh cài đặt**, rồi dán vào Terminal tại thư mục dự án. Tải lại tiện ích sau khi cài. Bộ cài chỉ đăng ký Native Messaging cho tài khoản macOS hiện tại; không cần `sudo`, không tạo Login Item hoặc LaunchAgent. Hỗ trợ Chrome, Chromium và Chrome for Testing với thư mục dữ liệu mặc định. Hồ sơ dùng `--user-data-dir` riêng cần đăng ký host trong `NativeMessagingHosts` của thư mục dữ liệu đó theo tài liệu Chrome.

Chrome mở từ Finder không đọc cấu hình shell. Bộ cài lưu PATH tại lúc cài, thêm thư mục chứa Node, `~/.local/bin`, `~/.cargo/bin`, `~/.opencode/bin`, `~/.npm-global/bin`, `/opt/homebrew/bin` và `/usr/local/bin`. Với CLI ở chỗ khác, đặt `CODEX_BINARY`, `UV_BINARY` (hoặc `COLAB_PYTHON_BINARY`, `ANTIGRAVITY_PYTHON_BINARY`), `OPENCODE_BINARY` hoặc `CLAUDE_BINARY` thành đường dẫn tuyệt đối trước khi cài lại. Không đặt token/API key vào các biến đường dẫn này. Cài lại khi di chuyển dự án hoặc cập nhật đường dẫn Node/CLI; bộ cài từ chối ghi đè đăng ký đang thuộc checkout khác.

Gỡ tự khởi động bằng `npm run uninstall:autostart`; lịch sử và đăng nhập được giữ lại. Để dừng bridge thủ công, dùng `Ctrl+C` trong Terminal hoặc `node scripts/stop.mjs`.

OpenCode là tùy chọn: trên Mac dùng `npm install -g @opencode/cli`, rồi `opencode auth login`. Các lệnh `npm.cmd` trong phần hướng dẫn Windows bên dưới tương ứng với `npm` trên macOS. Xem [chi tiết tự khởi động](docs/autostart.md), [dữ liệu được xử lý](docs/privacy.md) và [giới hạn Colab/Chrome](docs/terms-review.md).

Đây là tiện ích độc lập, không do Google hoặc OpenAI phát hành hay bảo chứng. Bản hiện tại dành cho sử dụng cục bộ với tài khoản riêng của từng người. Không cung cấp runtime Colab hoặc tài khoản AI của bạn cho người khác qua bridge. Cơ chế đăng nhập Codex app-server hiện tại không dành cho dịch vụ thương mại hoặc hosted; xem [tài liệu OpenAI](https://learn.chatgpt.com/docs/app-server#auth-endpoints) trước khi thay đổi mô hình sử dụng.

**Trước khi kết nối:** nội dung notebook mà agent đọc, output được yêu cầu, tin nhắn và file đính kèm có thể được gửi đến nhà cung cấp model đã chọn. Lịch sử còn được lưu trên máy bởi bridge và CLI. Chỉ sử dụng dữ liệu bạn có quyền chia sẻ. Đọc [luồng dữ liệu và lưu trữ](docs/privacy.md), [giới hạn sử dụng và kết quả rà soát](docs/terms-review.md), cùng [thông tin thư viện](THIRD_PARTY_NOTICES.md). Rà soát mã nguồn không bảo đảm mọi tác vụ đều hợp lệ hoặc tài khoản sẽ không bị hạn chế.

## Dùng thêm Claude (tùy chọn)

Sidebar chạy Claude Code CLI mà bạn tự cài và tự đăng nhập, rồi cấp cho nó hai công cụ notebook qua MCP cục bộ. [Cài Claude Code](https://code.claude.com/docs/en/setup), sau đó chạy trong Terminal:

```sh
claude update
claude auth login
```

`claude auth login --console` dùng tài khoản Claude Console (tính phí theo API). Đăng nhập trong app Claude trên máy tính không thay cho bước này.

1. Khởi động lại bridge (`npm run restart:bridge`) và tải lại tiện ích ở `chrome://extensions/`.
2. Bấm tên model cạnh ô nhập chat → **Nhà cung cấp** → **Claude**.
3. Chọn model và mức effort. Danh sách lấy trực tiếp từ CLI theo tài khoản của bạn, gồm mục **Mặc định** do CLI quyết định. Vừa đăng nhập hoặc cập nhật CLI thì bấm **Tải lại model**.
4. Bấm **Kết nối notebook** rồi gửi tin nhắn.

- **Công cụ:** Claude có hai công cụ notebook, và thêm hai công cụ chỉ đọc file khi chat gắn với thư mục dự án. Công cụ có sẵn của Claude Code (chạy lệnh, đọc/ghi file, web), MCP khác, plugin, hook, `CLAUDE.md` và bộ nhớ tự động không được nạp. Công tắc **Cho phép chạy cell**, nhật ký hoạt động, ảnh đính kèm và nút **Dừng** hoạt động như với Codex.
- **Phiên chat:** mỗi tab nhớ phiên, model và effort riêng, kể cả sau khi khởi động lại bridge. Tiến trình Claude rảnh 5 phút sẽ đóng và tự tiếp tục khi bạn nhắn tiếp. Claude Code tự xóa phiên cũ (mặc định sau 30 ngày); khi đó sidebar báo rằng Claude bắt đầu ngữ cảnh mới.
- **Output lớn:** Claude nhận trọn kết quả tới 500.000 ký tự mỗi lần gọi; vượt mức này, Claude được yêu cầu đọc khoảng cell nhỏ hơn.
- **Cấu hình:** `settings.json` cá nhân không được nạp, nên `apiKeyHelper` hoặc `env` đặt trong đó không có tác dụng. Biến môi trường của tiến trình bridge (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, Bedrock, Vertex, Foundry) vẫn được dùng; bridge do Chrome tự mở không nhận biến đặt trong shell profile. Nếu CLI không nằm trong PATH, đặt `CLAUDE_BINARY` thành đường dẫn tuyệt đối trước khi mở bridge hoặc cài tự khởi động.
- **Chat theo thư mục dự án:** khi tab đang dùng Claude, biểu tượng thư mục liệt kê các phiên Claude Code của thư mục đó. [Cách dùng](#dùng-hằng-ngày).

Bridge chạy bản CLI nguyên gốc và không đọc, lưu hay chuyển tiếp thông tin đăng nhập Claude. Mỗi người dùng đăng nhập bằng tài khoản của chính mình; không dùng bridge để chia sẻ hoặc bán lại quyền dùng Claude. [Quy định của Anthropic](https://code.claude.com/docs/en/legal-and-compliance).

Kiểm tra tích hợp với CLI thật và API giả lập trên localhost (không cần đăng nhập, không gọi model bên ngoài): `npm run test:claude`.

## Dùng thêm OpenCode (tùy chọn)

Luồng cài và sử dụng Codex bên dưới vẫn giữ nguyên. Để thêm OpenCode trên máy chạy bridge:

```powershell
npm.cmd install -g @opencode/cli
opencode auth login
opencode --version
```

Dùng OpenCode CLI v2 (`@opencode/cli`) để tương thích với dữ liệu OpenCode Desktop v2. Gói cũ `opencode-ai` là CLI v1 và không đọc được database đã nâng cấp lên v2. Nếu đã cài gói cũ, chạy `npm.cmd uninstall -g opencode-ai` trước. Hoàn tất đăng nhập nhà cung cấp trong terminal theo [hướng dẫn OpenCode](https://dev.opencode.ai/v2/docs/cli/providers). Sidebar dùng lại cấu hình model và thông tin đăng nhập của OpenCode trên máy; không cần đưa API key vào tiện ích. OpenCode là backend chạy agent, còn danh sách model bên trong đến từ các nhà cung cấp bạn đã kết nối.

1. Sau khi cập nhật code, chạy `npm.cmd ci`, khởi động lại bridge và tải lại tiện ích ở `chrome://extensions/`.
2. Bấm tên model cạnh ô nhập chat → **Nhà cung cấp** → **OpenCode**.
3. Chọn model. Danh sách lấy trực tiếp từ các provider đã kết nối trong OpenCode; mức effort/variant hiển thị nếu model cung cấp.
4. Bấm **Kết nối notebook** rồi gửi tin nhắn như bình thường. Nếu vừa cài CLI hoặc đăng nhập thêm provider, bấm **Tải lại model**.

Mỗi tab chat ghi nhớ backend, model, mức effort và phiên hội thoại riêng. Khi đổi provider ở chat đã có nội dung, sidebar mở một tab mới và giữ tab cũ để bạn quay lại. Notebook mới và lịch sử cũ chưa có trường provider mặc định dùng Codex. Tạo tab mới trong một chat OpenCode sẽ tiếp tục chọn OpenCode.

**Tiếp tục chat bằng nhà cung cấp khác:** trong một tab đã có lịch sử, chờ hoặc bấm **Dừng** lượt hiện tại rồi chọn Codex, Claude hoặc OpenCode ở dòng **Tiếp tục bằng**. Sidebar mở một tab có bản sao hội thoại, yêu cầu chưa hoàn tất, nhật ký tiến độ và thư mục dự án (nếu có); lấy thêm văn bản và kết quả công cụ từ phiên CLI cục bộ khi còn truy cập được. Chọn model, sửa yêu cầu tiếp tục nếu cần và bấm **Gửi** để nạp ngữ cảnh vào nhà cung cấp mới. Bạn có thể chuyển qua lại nhiều lần khi thay đổi hạn mức của từng dịch vụ. Tab gốc và kết nối notebook vẫn có thể dùng lại.

Để tiết kiệm token, tin nhắn đầu tiên chỉ kèm bản tóm gọn tối đa khoảng 12.000 ký tự: yêu cầu đầu tiên, các tin gần nhất, bước đã làm, lỗi và cell còn chạy. Đoạn code dài được giữ khung (tên hàm, lớp, tham số); tin dài giữ các dòng có quyết định, số liệu, lỗi; tin cũ không đủ chỗ được liệt kê ý chính kèm số trang có bản đầy đủ. Việc chọn lọc chạy bằng code trên máy, không gọi thêm model. Kết quả công cụ và tin cũ hơn nằm trong các trang lịch sử; khi cần, trợ lý tìm đúng đoạn bằng `handoff_search` hoặc mở một trang nhỏ bằng `handoff_read`.

**Đổi model giữa một chat dài:** model mới phải đọc lại cả chat từ đầu. Bấm **Chat gọn** trước, rồi chọn model trong tab mới; model chỉ phải đọc bản tóm gọn. Khi transcript gốc thiếu hoặc vượt giới hạn dung lượng, sidebar báo rằng phần lịch sử cũ có thể thiếu. Ảnh đính kèm, suy luận nội bộ của model và phiên CLI nguyên bản không chuyển được; đính kèm lại ảnh nếu cần. Quyền chạy cell cần bật lại cho tab nhận. Trợ lý kiểm tra trạng thái notebook hiện tại trước khi tiếp tục để tránh chạy lại một cell đã được gửi.

Các nhà cung cấp không nối trực tiếp với nhau. Bridge ghi lịch sử vào một bộ nhớ chung dạng văn bản, và mỗi nhà cung cấp chỉ nhận từ đó. Thêm nhà cung cấp mới chỉ cần khai báo riêng cho nó, theo hướng dẫn trong [`bridge/providers.mjs`](bridge/providers.mjs); hàm đọc lịch sử gốc trong [`bridge/native-history.mjs`](bridge/native-history.mjs) là tùy chọn. Chat dự án chuyển sang OpenCode vẫn đọc được thư mục dự án; mở thư mục mới từ tab OpenCode thì dùng Codex.

OpenCode chỉ được cấp hai công cụ notebook qua MCP của bridge. Đọc/sửa cell, file đính kèm, hoạt động trực tiếp, nút **Dừng** và công tắc **Cho phép chạy cell** dùng chung chính sách của sidebar. Mỗi chat OpenCode dùng server cục bộ và token công cụ riêng; server chỉ khởi động khi cần, rồi đóng khi đổi tab hoặc dừng bridge. Cấu hình toàn cục của OpenCode không bị sửa. Nếu CLI không nằm trong PATH, có thể đặt biến môi trường `OPENCODE_BINARY` thành đường dẫn tuyệt đối tới executable OpenCode trước khi mở bridge.

Từng provider có điều khoản và phương thức xác thực riêng. Dùng thông tin đăng nhập được provider cho phép cho OpenCode; không dùng plugin chuyển tiếp cookie/token từ ứng dụng khác để vượt hạn chế. Với Claude qua OpenCode, dùng Anthropic API key hoặc dịch vụ cloud được hỗ trợ; không dùng đăng nhập thuê bao Claude Pro/Max. [Hướng dẫn provider OpenCode](https://opencode.ai/docs/providers/#anthropic) · [Quy định xác thực Anthropic](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

Kiểm tra tích hợp với CLI OpenCode thật, model giả lập trên localhost và notebook giả lập (không cần API key hoặc gọi model bên ngoài):

```powershell
npm.cmd run test:opencode
```

Bài kiểm tra xác nhận trả lời trực tiếp, gọi công cụ Colab, chặn chạy cell khi chưa bật quyền, tiếp tục phiên sau khi đổi tab và hủy lượt đang chạy. Giao thức dựa trên [OpenCode Server API](https://opencode.ai/docs/server/). Muốn dùng Claude trực tiếp, xem mục **Dùng thêm Claude**.

## Dùng thêm Antigravity (tùy chọn)

Backend **Antigravity** chạy agent bằng [Google Antigravity SDK](https://github.com/google-antigravity/antigravity-sdk-python) (`google-antigravity` trên PyPI, ghim phiên bản trong `bridge/python-env.mjs`; đổi phiên bản thì bridge tải và dựng lại venv ở lần dùng kế tiếp, cần có mạng). Bridge tự tạo một persistent virtualenv cục bộ trong `.state/venv-antigravity` bằng `uv` (với `--no-cache` và cách ly `UV_CACHE_DIR`) ở lần dùng đầu tiên hoặc khi chạy `npm run setup -- --antigravity`, rồi gọi trực tiếp `python` từ venv đó ở runtime — không cần cài gói Python toàn cục và không giữ tiến trình `uv`/`uvx` chạy ngầm.

1. Cài [uv](https://docs.astral.sh/uv/) (đã cần cho kết nối Colab) và có khóa Gemini API: đặt biến môi trường `GEMINI_API_KEY` (hoặc `ANTIGRAVITY_API_KEY`) rồi mở lại bridge. Với Vertex AI, đặt `GOOGLE_GENAI_USE_VERTEXAI=True`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` và chạy `gcloud auth application-default login`.
2. Bấm tên model → **Nhà cung cấp** → **Antigravity**, chọn model rồi **Kết nối notebook** như với các backend khác. Mặc định dùng model mặc định của SDK; thêm model khác bằng `ANTIGRAVITY_MODELS=model-a,model-b`. Mức effort ánh xạ sang thinking level (`minimal` … `xhigh`).
3. Antigravity không được cấp công cụ tích hợp (shell, file, web). Agent chỉ thấy các công cụ của chat (hai công cụ notebook, cùng công cụ đọc dự án/lịch sử chuyển tiếp khi có) qua MCP loopback của bridge, có token riêng cho từng chat, và đi qua cùng chính sách **Cho phép chạy cell**, nút **Dừng**, file đính kèm và hoạt động trực tiếp như các backend khác. Phiên hội thoại lưu trong `.state/workspace/antigravity/` và được tiếp tục khi quay lại tab. Đổi model hoặc effort giữa hai lượt sẽ khởi động lại worker nhưng giữ cùng phiên.

Lần chạy đầu `uv` tạo `.state/venv-antigravity` và tải SDK nên có thể mất vài chục giây; các lần sau chạy trực tiếp `python` trong venv ngay lập tức. Kiểm tra bằng `npm.cmd test` (dùng worker giả, không cần khóa API).

## Cài lần đầu trên Windows

### 1. Chuẩn bị công cụ

- **Google Chrome 116 trở lên.** Dùng cùng một hồ sơ Chrome để cài tiện ích và mở notebook.
- **Node.js 22.13 trở lên.** Chọn bản LTS và cài bằng Windows Installer. npm đi kèm Node.js. [Tải Node.js](https://nodejs.org/en/download)
- **Git for Windows.** Git dùng để tải mã nguồn dự án và giúp `uv` tải Colab MCP vào virtualenv cục bộ `.state/venv-colab` khi chạy `setup`. [Tải Git for Windows](https://git-scm.com/install/windows)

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
uv --version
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

`npm.cmd run setup` tạo khóa kết nối riêng cho máy, chuẩn bị sẵn persistent Python virtualenv tại `.state/venv-colab` (dùng `uv` một lần rồi thoát, không giữ `uvx` chạy ngầm), cập nhật `.agents/mcp_config.json` trỏ tới binary `colab-mcp` trong venv đó, và in đường dẫn thư mục `extension` cần chọn ở bước sau. Khi thấy **Colab Codex Sidebar ready**, giữ cửa sổ PowerShell mở để bridge tiếp tục chạy. Trên Windows, `npm.cmd` cũng chạy được khi PowerShell chặn `npm.ps1`.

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

**Kết nối notebook** ghép sidebar với tài liệu đang mở. Bạn có thể đọc, thêm và sửa cell khi runtime Colab chưa bật. Chỉ cần runtime khi chạy code để tạo kết quả mới.

### Tự chạy bridge khi mở sidebar trên Windows

Chỉ cần cài một lần sau khi đã nạp tiện ích vào Chrome:

1. Trong thư mục dự án, nhấp đúp **Install Bridge Autostart.cmd**. Bộ cài tự tìm đúng ID tiện ích đã nạp từ thư mục `extension`. Nếu chưa tìm thấy, mở `chrome://extensions`, chép ID của **Codex for Colab** và dán vào cửa sổ cài đặt.
2. Vào `chrome://extensions` → **Reload / Tải lại Codex for Colab**. Nếu Chrome yêu cầu xác nhận quyền mới, xác nhận để dùng tự khởi động.
3. Đóng cửa sổ bridge mở thủ công nếu không còn lượt chat đang chạy. Từ lần sau, mở sidebar là bridge tự chạy ngầm; không cần mở terminal.

Hoặc cài bằng PowerShell trong thư mục dự án:

```powershell
npm.cmd run install:autostart
```

Nếu cần chỉ định ID: `npm.cmd run install:autostart -- --extension-id <ID trên chrome://extensions>`. Trong sidebar → **Thiết lập → Cài tự khởi động lần đầu → Chép lệnh cài đặt**, bạn có thể chép lệnh chứa đúng ID hiện tại.

Bộ cài dùng Native Messaging của Chrome, đăng ký trong tài khoản Windows hiện tại, không cần Administrator và không thêm chương trình vào Windows Startup. Mỗi teammate cần cài trên máy của mình. [Tài liệu Native Messaging của Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)

## Dùng hằng ngày

- Nếu đã cài tự khởi động, mở sidebar để chạy bridge. Nếu chưa cài hoặc đã tắt tùy chọn này, mở [Start Codex Sidebar.cmd](Start%20Codex%20Sidebar.cmd), sau đó mở notebook và sidebar.
- Trong **Thiết lập**, **Tự khởi động bridge** được lưu riêng trên hồ sơ Chrome này. Tắt công tắc không dừng bridge đang chạy. **Khởi động bridge** vẫn dùng được khi công tắc tắt. **Dừng bridge** dừng dịch vụ cho mọi sidebar dùng chung bridge trên máy, sau khi lưu lịch sử; bridge từ chối dừng nếu còn phiên đang xử lý.
- Sau khi bấm **Dừng bridge**, các sidebar không tự bật lại, kể cả khi đóng/mở sidebar trong cùng phiên Chrome. Bấm **Khởi động bridge / Kết nối lại** để dùng tiếp. Khi Chrome khởi động lại, trạng thái dừng tạm kết thúc; công tắc tự khởi động vẫn được giữ nguyên.
- Bridge tự mở sẽ dừng sau khoảng **2 phút** khi không còn sidebar kết nối, không còn lượt đang chạy/kết nối và không có dữ liệu chờ ghi. Bridge mở thủ công không áp dụng tự dừng. Có thể dùng **Ctrl+C** hoặc [Stop Codex Sidebar.cmd](Stop%20Codex%20Sidebar.cmd) để dừng bridge thủ công.
- Bấm tên **model + effort** cạnh nút gửi để đổi model hoặc chọn mức effort bằng thanh trượt. Nút ↻ đưa effort về mặc định của model.
- Trong luồng chat, nhóm **Đang làm việc / Đã làm việc** hiển thị các công cụ đang chạy, kết quả hoàn tất hoặc lỗi và thời gian thực hiện. Bấm tiêu đề nhóm để mở hoặc thu gọn. Các sự kiện công cụ do app-server phát ra được hiển thị theo hoạt động thực tế. [Sự kiện app-server](https://learn.chatgpt.com/docs/app-server#events)
- Dấu **+** trong ô chat dùng để đính kèm file. Bạn cũng có thể kéo thả file hoặc dán ảnh. Tối đa **5 file, tổng 10 MB**. Hỗ trợ ảnh, PDF, DOCX, CSV, JSON, notebook và các định dạng mã nguồn thông dụng. Với ZIP, Codex nhận danh sách và trích đoạn từ một số file văn bản bên trong. File đính kèm đi vào cuộc chat Codex.
- Nút **micro** cạnh dấu **+** để đọc tin nhắn bằng tiếng Việt. Lần đầu, chọn **Cho phép** trong cửa sổ vừa mở rồi bấm lại nút micro. Chữ hiện ngay trong ô chat tại vị trí con trỏ; bấm micro lần nữa hoặc **Esc** để dừng, sửa nếu cần rồi gửi. Sidebar không tự gửi. Bạn có thể ngừng nói để suy nghĩ; micro tự tắt sau khoảng 1 phút im lặng. Gõ phím cũng dừng nghe. Đọc sẵn tin nhắn tiếp theo được cả khi trợ lý đang làm việc. Bấm **Ctrl+Z** (**Cmd+Z** trên Mac) ngay sau khi dừng để bỏ đoạn vừa đọc; nếu bạn gõ phím trong lúc đang nghe thì có thể không hoàn tác được đoạn đó. Thuật ngữ tiếng Anh dễ bị nhận sai và chữ không có dấu câu. Chrome gửi âm thanh tới dịch vụ của Google; xem [dữ liệu giọng nói](docs/privacy.md#nhập-bằng-giọng-nói).
- **Cho phép chạy cell** mặc định tắt. Tùy chọn này kiểm soát việc chạy code. Nếu chỉ muốn đọc, hãy ghi rõ “đừng sửa hoặc chạy cell” trong yêu cầu. **Dừng** ngắt lượt Codex. Nếu cell đã bắt đầu chạy, dùng nút dừng của Colab để ngắt cell.
- Khi chưa cho phép chạy cell, chỉ các công cụ tài liệu đã nhận diện (`get_cells`, `list_cells`, `add_code_cell`, `add_text_cell`, `update_cell`, `delete_cell`, `move_cell`) được đi qua. Công cụ mới hoặc tên tương tự vẫn yêu cầu quyền thực thi. Công tắc không kiểm tra hay miễn trừ điều khoản cho nội dung code.
- Nếu công cụ hoặc kết nối báo rõ tài khoản bị Colab chặn vì chính sách, bridge ngắt worker, tắt quyền chạy cell và chặn các lần gọi tiếp theo của notebook đó trong phiên bridge. Xem thông báo của Google và dùng quy trình kháng nghị khi cần; chỉ bấm **Kết nối notebook** để kiểm tra lại sau khi quyền truy cập được khôi phục. Không dùng tính năng kết nối lại, tài khoản khác hoặc runtime khác để vượt lệnh chặn. Nếu cảnh báo chỉ xuất hiện trong giao diện Colab, bridge có thể không nhận được lý do và chỉ báo timeout.
- Dấu **+** ở đầu sidebar mở một **tab chat mới**, bắt đầu ngữ cảnh mới và giữ lại chat cũ. Bấm **Chat 1**, **Chat 2**… dưới phần kết nối để chuyển qua lại. Mỗi notebook có các tab riêng; lịch sử, model/effort và tab đang chọn được lưu trên máy đang chạy bridge. Chat đang có trước khi cập nhật trở thành **Chat 1**.
- Các tab dùng chung notebook và kết nối MCP. Chờ lượt trả lời/kết nối hoàn tất hoặc bấm **Dừng** trước khi đổi tab. Mỗi lần đổi tab, **Cho phép chạy cell** tắt lại. Chưa có thao tác xóa tab; chat cũ tiếp tục được giữ.
- Bấm biểu tượng thư mục ở đầu sidebar và dán đường dẫn tuyệt đối của dự án. Tab đang dùng Claude thì danh sách gồm các phiên Claude Code; tab Codex hoặc OpenCode thì gồm các chat Codex. Chat **Đã ẩn** trong sidebar được mở lại đúng tab của nó, còn chat từ Codex app/CLI hoặc Claude Code được chép văn bản người dùng và trợ lý từ tối đa 12 lượt đã hoàn tất; chat gốc giữ nguyên. Chọn **Chat mới trong dự án** rồi bấm **Mở** để tạo tab mới với thư mục đó. Tab đang trống được dùng lại thay vì mở thêm tab. Tên thư mục xuất hiện dưới các tab chat.
- Nếu đổi tên thư mục Git của dự án, Claude Desktop có thể vẫn giữ transcript theo tên cũ. Sidebar đề xuất các chat được gắn nhãn **Thư mục cũ** khi metadata Git của Claude Desktop liên kết được đúng một thư mục cũ đã mất, trong cùng thư mục cha và có cùng origin. Liên kết này dựa trên origin, nên cần đối chiếu tên cũ khi đã xóa và clone lại repository. Mở một chat như vậy sẽ chép lịch sử vào tab gắn với thư mục mới.
- Trong chat dự án, Codex hoặc Claude có thể đọc file văn bản UTF-8 tối đa 64 KiB trong thư mục đã chọn. Dùng **Kết nối notebook** để cấp ngữ cảnh notebook qua MCP. [Dữ liệu chat dự án](docs/privacy.md#chat-trong-dự-án).
- Khi đọc tổng quan, Codex bắt đầu với tối đa 10 cell, chưa lấy output, rồi đọc tiếp khi cần. Output dài hoặc hình ảnh có thể làm phản hồi lớn, chỉ yêu cầu output của những cell cần xem.
- Kết nối notebook được giữ cho đến khi bạn đóng sidebar. Cell chạy lâu, đọc chậm hoặc output quá lớn không làm ngắt kết nối. Kết nối vẫn mất khi bạn tải lại, đóng hoặc đổi notebook trong tab Colab, khi dừng bridge, hoặc khi Colab chặn tài khoản. Nếu sidebar chỉ mất liên lạc với bridge trong chốc lát, bridge giữ notebook 15 giây để sidebar nối lại; nếu mất liên lạc đúng lúc đang chờ bạn chấp nhận kết nối, hãy bấm **Kết nối notebook** lại.
- Mỗi lần gọi chờ cell tối đa 3 phút. Quá thời gian đó cell vẫn chạy trên Colab; trợ lý dùng `wait_for_running_cell` để chờ tiếp và lấy kết quả. Bridge không gửi thêm lệnh chạy cell khi lệnh trước chưa xong. Bấm **Dừng** thì trợ lý thôi chờ, còn cell vẫn chạy; muốn dừng cell, dùng nút dừng của Colab.
- `get_cells` có tối đa 90 giây để đọc cell và output. Khi xem ảnh hoặc biểu đồ lớn, chat lấy output từng cell. Thao tác sửa quá giờ có thể đã hoàn tất trên Colab, nên trợ lý phải đọc lại notebook trước khi lặp lại. Nếu notebook không còn phản hồi, bấm **Kết nối notebook** để tạo kết nối mới.
- Mỗi phản hồi của notebook được tối đa 8 MiB, tính cả ảnh mã hóa và JSON. Nếu trợ lý báo output quá lớn, hãy dùng ảnh có độ phân giải thấp hơn hoặc đính kèm ảnh trực tiếp trong chat.

Sidebar mở 50 tin nhắn gần nhất. Cuộn lên và bấm **Xem tin nhắn trước** để tải thêm, trong phạm vi 300 tin nhắn được giữ cho mỗi chat. Bản nháp và file đang chọn được giữ riêng cho từng tab chat và notebook trong cùng một phiên sidebar. Khi đóng hoặc tải lại sidebar, bản nháp trong RAM sẽ kết thúc.

Lịch sử hoạt động được lưu cùng chat, mỗi nhóm giữ tối đa 100 hoạt động gần nhất. Lượt bị ngắt sẽ hiển thị **Đã dừng**, công cụ lỗi được đánh dấu riêng. Nhật ký chỉ ghi tên hoạt động và mô tả ngắn, công cụ notebook ghi tên và phạm vi cell khi có.

Sidebar cập nhật từng dòng hoạt động thay đổi và giữ nguyên các khối code đã hoàn tất khi phần giải thích tiếp tục được viết. Nhóm đang thu gọn chỉ cập nhật phần tiêu đề; danh sách sẽ cập nhật khi mở lại. Bridge và tiện ích mới truyền phần thay đổi của nhật ký; nếu thiếu sự kiện, sidebar đọc lại trạng thái hiện tại. Tiện ích cũ vẫn nhận bản đầy đủ.

Bridge nạp lịch sử khi bạn mở notebook và giữ tối đa 5 lịch sử không hoạt động trong RAM. Phiên đang mở, đang xử lý hoặc chưa lưu được giữ lại. PDF, DOCX, ZIP và file từ 256 KB được trích xuất trong worker riêng: một tác vụ chạy, tối đa 4 tác vụ chờ, timeout 30 giây. Khi hàng đợi đầy hoặc đọc lỗi, sidebar báo lỗi để bạn gửi lại; không tự chạy lại công cụ notebook.

Khi đính kèm `.ipynb`, bản xem trước lấy nội dung cell code, Markdown và raw theo thứ tự, bỏ output và dữ liệu ảnh nhúng. Mỗi cell có giới hạn 2.000 ký tự, tổng phần xem trước tối đa 12.000 ký tự. Thông tin đi kèm cho biết bản xem trước có bị cắt hay không.

## Dùng chung notebook với teammate

Mỗi người cài tiện ích, chạy bridge và đăng nhập Codex trên máy của mình. Tài khoản Google trên tab Colab quyết định quyền truy cập notebook. Tài khoản ChatGPT đăng nhập trong Codex CLI trên từng máy quyết định phiên Codex mà sidebar sử dụng.

Nếu nhiều người mở cùng một notebook, các chỉnh sửa có thể xuất hiện trong notebook chung. Mỗi bridge lưu lịch sử chat cục bộ trong `.state/sessions/`, mỗi notebook một file, với danh mục `.state/sessions-index.json`. Bản cũ `.state/sessions.json` tự được chuyển đổi khi bridge khởi động và được giữ nguyên làm bản phục hồi. Sau khi nâng cấp, hãy sao lưu cả thư mục `.state/`; file cũ không nhận các tin nhắn mới. Giữ riêng thư mục `.state/` và file `extension/local-config.js` vì chúng chứa dữ liệu phiên hoặc khóa kết nối cục bộ.

Lưu lịch sử chat trên máy và lưu nội dung notebook lên Google Drive là hai việc riêng. Trước khi reload notebook sau khi tạo/sửa cell, kiểm tra Colab báo đã lưu; có thể bấm **Ctrl+S** trong vùng notebook. Các tối ưu này không bổ sung xác nhận lưu Drive.

## Cập nhật và xử lý lỗi

Sau khi cập nhật mã nguồn và cài dependencies, chạy `npm.cmd run restart:bridge` để khởi động lại bridge mà các sidebar không bị ghi nhầm trạng thái đã bấm Dừng. Nếu extension đang mở từ bản cũ, Reload tiện ích một lần tại `chrome://extensions/` để nạp JavaScript mới. Khi công tắc **Tự khởi động bridge** bật, mở sidebar hoặc mất kết nối tiến trình sẽ tự gọi bộ khởi động; bấm **Dừng bridge** vẫn giữ trạng thái dừng chủ động.

Trước khi cập nhật, dừng bridge bằng **Ctrl+C**. Nếu cài bằng Git, chạy `git pull --ff-only` trong thư mục dự án. Nếu dùng ZIP, tải và giải nén bản mới. Trong thư mục đã cập nhật, chạy `npm.cmd ci`, `npm.cmd run setup` và `npm.cmd start`. Sau đó vào `chrome://extensions/` và bấm **Reload / Tải lại** trên thẻ **Codex for Colab**. Nếu đã chuyển thư mục dự án, dùng **Load unpacked** để chọn thư mục `extension` mới.

Nếu đã cài tự khởi động, có thể dừng qua **Thiết lập → Dừng bridge** trước khi cập nhật; sau cập nhật và Reload, bấm **Khởi động bridge**. Khi đổi vị trí thư mục dự án hoặc ID tiện ích, chạy lại **Install Bridge Autostart.cmd**. Để gỡ tính năng này, chạy **Uninstall Bridge Autostart.cmd** hoặc `npm.cmd run uninstall:autostart`. Thao tác gỡ không xóa lịch sử hay phiên đăng nhập Codex, và không dừng bridge đang chạy.

| Hiện tượng | Cách xử lý |
| --- | --- |
| Sidebar báo **Offline** | Mở bridge, kiểm tra có dòng **Colab Codex Sidebar ready**, rồi bấm **⚙ → Kết nối lại**. |
| Sidebar báo chưa dùng được bộ tự khởi động | Chạy **Install Bridge Autostart.cmd**, kiểm tra ID tiện ích và Reload. Có thể dùng **Start Codex Sidebar.cmd** để chạy thủ công. |
| Sidebar báo bridge đang chạy là bản cũ | Dừng lượt chat đang chạy, dừng bridge cũ, rồi mở lại bằng bản mã nguồn mới. Nếu ID/đường dẫn đổi, cài lại tự khởi động. |
| `thread … already has an active writer` | Một phiên Codex khác đang giữ quyền ghi chat. Bản mới tự tạo nhánh từ lịch sử đã kết thúc khi lỗi xuất hiện lúc khôi phục chat, trước khi gửi lượt mới; giữ lịch sử trên sidebar và chat gốc. Nếu lượt cũ còn đang chạy, chờ hoặc dừng nó rồi gửi lại. Không xóa file khóa hoặc tạo chat mới để xử lý lỗi này. |
| Sidebar báo **Chưa đăng nhập** | Chạy `codex login` và `codex login status`, sau đó khởi động lại bridge. |
| Sidebar báo thiếu cấu hình hoặc sai khóa ghép cặp | Chạy `npm.cmd run setup` trong đúng thư mục dự án, rồi tải lại tiện ích. |
| Có **Local** nhưng notebook chưa kết nối | Bấm **Kết nối notebook** và xem Colab có đang chờ xác nhận **Connect** không. Nếu kết nối hết thời gian, chọn **⚙ → Quyền kết nối Colab**, đặt **Local network access / Loopback network** thành **Allow** cho Colab, rồi thử lại. |
| Chrome không thấy **Codex for Colab** | Kiểm tra thẻ tiện ích đã bật trong `chrome://extensions/` của hồ sơ đang dùng. Mở notebook Colab trước khi bấm biểu tượng tiện ích. |
| Bridge không tìm được `codex` hoặc `uv` | Mở lại PowerShell và kiểm tra bằng `where.exe codex.exe` và `where.exe uv.exe`. Nếu dùng vị trí cài riêng, đặt `CODEX_BINARY` hoặc `UV_BINARY` (hoặc `COLAB_PYTHON_BINARY` / `ANTIGRAVITY_PYTHON_BINARY` trỏ trực tiếp tới `python.exe`) thành đường dẫn đầy đủ trong PowerShell trước khi chạy bridge. |

## Kiến trúc và kiểm thử

Chrome Side Panel → bridge WebSocket cục bộ tại `127.0.0.1:8766` → Codex app-server, Claude Code CLI, OpenCode server hoặc Antigravity SDK worker → lớp kiểm soát công cụ của bridge → Google Colab MCP → notebook đang kết nối. [Codex app-server](https://learn.chatgpt.com/docs/app-server) · [Google Colab MCP](https://github.com/googlecolab/colab-mcp)

- `npm test` kiểm tra khóa notebook, cách ly phiên, quyền chạy cell, phân trang lịch sử, lưu dữ liệu, timeout và giao diện trên Chromium. Cài trình duyệt kiểm thử lần đầu bằng `npx playwright install chromium`.
- `npm run test:live -- --turn` thử app-server và Colab MCP thật với notebook giả lập. Lệnh dùng một lượt Codex.
- `node scripts/smoke-timeout.mjs` thử worker Python thật với một notebook giả có cell chạy lâu và một notebook giả trả output quá lớn; không dùng lượt Codex hay chạy cell.
- `npm run test:ui` thử tiện ích trên Chromium. Thêm `-- --colab` để đọc notebook trống công khai trên Colab thật. Cài trình duyệt kiểm thử bằng `npx playwright install chromium`. Dừng bridge trước vì bài kiểm thử dùng cùng cổng.
- `npm run test:colab` thử kết nối với notebook trống công khai trong hồ sơ Chromium sạch.
- `npm run test:autostart` thử Chrome → bộ khởi động Windows → bridge ngầm, mở nhiều sidebar, công tắc, Dừng và khởi động lại. Cần đã cài tự khởi động và bridge đang dừng; không gửi lượt Codex hay sửa notebook.
- `npm run test:writer` tái hiện khóa ghi bằng hai app-server thật và kiểm tra phục hồi nhánh, giữ công cụ notebook; không gửi lượt model hay gọi công cụ notebook. Các thread test được xóa khi kết thúc.
- `npm run bench:sidebar -- optimized` đo dữ liệu nhật ký truyền qua bridge, tái sử dụng DOM và số lần tô màu code.
- `npm run bench:storage` thử 20 notebook × 300 tin nhắn qua 2.020 lần mở; đo RAM, giới hạn cache và lượng ghi khi lưu một notebook.
- `npm run bench:attachments -- baseline` đo trích xuất PDF trên luồng chính; thay `baseline` bằng `optimized` để đo worker. Không gọi model hoặc dùng file người dùng.
- `npm run package` tạo bản ZIP tại `dist/colab-codex-sidebar.zip`.

Xem [báo cáo hiệu năng](docs/performance.md) để biết bộ dữ liệu, kết quả và giới hạn phép đo.

Xem [thiết kế và kiểm thử tự khởi động](docs/autostart.md) để biết phạm vi quyền, vòng đời bridge và cách xử lý lỗi.
