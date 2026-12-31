# Cài đặt

[Về README](../README.md) · Các lệnh dưới đây chạy tại thư mục dự án, nơi có file `package.json`.

## macOS

Cần Chrome 116+, Node.js 22.13+, Git, `uv` và Codex CLI (hoặc [nhà cung cấp khác](providers.md)). Nếu dùng Homebrew:

```sh
brew install node@22 uv
```

Kiểm tra `node`, `npm`, `git`, `uv` và `codex` chạy được trong Terminal, đăng nhập bằng `codex login`, rồi chạy:

```sh
git clone https://github.com/bachkhmt/AI_for_Colab.git
cd AI_for_Colab
npm ci
npm run setup
npm start
```

Tiếp tục ở phần [Nạp tiện ích](#nạp-tiện-ích-vào-chrome). Các file `.cmd` chỉ dành cho Windows.

## Windows

### 1. Chuẩn bị công cụ

- [Google Chrome](https://www.google.com/chrome/) 116 trở lên.
- [Node.js](https://nodejs.org/en/download) 22.13 trở lên, bản LTS, cài bằng Windows Installer.
- [Git for Windows](https://git-scm.com/install/windows).

Mở PowerShell và cài công cụ còn thiếu ([uv](https://docs.astral.sh/uv/getting-started/installation/#winget), [Codex CLI](https://learn.chatgpt.com/docs/config-file/environment-variables#installer-variables)):

```powershell
winget install --id astral-sh.uv -e
irm https://chatgpt.com/codex/install.ps1 | iex
```

Mở lại PowerShell để nhận PATH mới. Các lệnh sau đều phải in ra phiên bản:

```powershell
node --version
npm.cmd --version
git --version
uv --version
codex --version
```

### 2. Đăng nhập Codex

```powershell
codex login
codex login status
```

Hoàn tất đăng nhập ChatGPT trong trình duyệt rồi quay lại PowerShell. Bridge dùng phiên đăng nhập này, nên không cần API key và không cần chạy `codex mcp add`. [Tài liệu đăng nhập Codex CLI](https://learn.chatgpt.com/docs/cli/reference#codex-login)

### 3. Tải dự án và chạy bridge

```powershell
git clone https://github.com/bachkhmt/AI_for_Colab.git
cd AI_for_Colab
npm.cmd ci
npm.cmd run setup
npm.cmd start
```

Nếu tải bằng **Code → Download ZIP**, giải nén trước rồi mở PowerShell tại thư mục có `package.json`. Dùng `npm.cmd` vì PowerShell có thể chặn `npm.ps1`. Giữ cửa sổ mở khi thấy `Colab Codex Sidebar ready`.

Lần sau có thể nhấp đúp [Start Codex Sidebar.cmd](../Start%20Codex%20Sidebar.cmd) để mở và [Stop Codex Sidebar.cmd](../Stop%20Codex%20Sidebar.cmd) để dừng.

## Lệnh setup làm gì

`npm run setup` tạo khóa ghép cặp riêng cho máy, dựng môi trường Python tại `.state/venv-colab` bằng `uv`, và ghi `.agents/mcp_config.json` trỏ tới `colab-mcp` trong môi trường đó. Khóa ghép cặp đã có được giữ nguyên khi chạy lại.

`colab-mcp` cần Python 3.13 hoặc 3.14. `uv` chọn đúng phiên bản và tự tải nếu máy chưa có, nên không dùng Python 3.9 có sẵn của Apple. Phiên bản các gói được khóa theo ngày trong [`bridge/python-env.mjs`](../bridge/python-env.mjs); khi mốc này đổi, bridge dựng lại môi trường ở lần dùng kế tiếp và cần có mạng.

## Nạp tiện ích vào Chrome

1. Mở `chrome://extensions` trong đúng hồ sơ Chrome bạn dùng để mở notebook.
2. Bật **Developer mode / Chế độ dành cho nhà phát triển**.
3. Bấm **Load unpacked / Tải tiện ích đã giải nén** và chọn thư mục `extension`, nơi có file `manifest.json`.
4. Bấm biểu tượng mảnh ghép trên thanh công cụ Chrome rồi ghim **Colab-Buddy**.

[Hướng dẫn nạp tiện ích của Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## Tự khởi động bridge

Bước này không bắt buộc. Sau khi cài, mở sidebar là bridge tự chạy ngầm, không cần giữ terminal.

1. Nạp tiện ích vào Chrome trước.
2. macOS: chạy `npm run install:autostart`. Windows: nhấp đúp `Install Bridge Autostart.cmd`, hoặc chạy `npm.cmd run install:autostart`.
3. Vào `chrome://extensions` và bấm **Reload / Tải lại** trên thẻ Colab-Buddy.

Nếu bộ cài không tìm thấy ID tiện ích, mở sidebar, chọn **Thiết lập → Cài tự khởi động lần đầu → Chép lệnh cài đặt**, rồi chạy lệnh đó. Lệnh đầy đủ có dạng:

```sh
npm run install:autostart -- --extension-id <ID>
```

Bộ cài đăng ký [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) cho tài khoản hệ điều hành hiện tại. Nó không cần quyền quản trị, không thêm mục khởi động cùng máy, và từ chối ghi đè đăng ký của một bản cài khác. Trên macOS, bộ cài hỗ trợ Chrome, Chromium và Chrome for Testing ở thư mục dữ liệu mặc định. Hồ sơ dùng `--user-data-dir` riêng phải tự đăng ký host.

Gỡ bằng `npm run uninstall:autostart` hoặc `Uninstall Bridge Autostart.cmd`. Lịch sử chat và phiên đăng nhập được giữ lại; bridge đang chạy không bị dừng.

Vòng đời, quyền và thiết kế của bộ khởi động: [docs/autostart.md](autostart.md).

## Đường dẫn công cụ tùy chỉnh

Chrome mở từ Finder không đọc cấu hình shell. Vì vậy bộ cài tự khởi động lưu PATH tại lúc cài và thêm thư mục chứa Node, `~/.local/bin`, `~/.cargo/bin`, `~/.opencode/bin`, `~/.npm-global/bin`, `/opt/homebrew/bin` và `/usr/local/bin`.

Nếu công cụ nằm ở chỗ khác, đặt biến tương ứng thành đường dẫn tuyệt đối trước khi mở bridge. Trên macOS có dùng tự khởi động, đặt biến rồi cài lại:

| Biến | Trỏ tới |
| --- | --- |
| `CODEX_BINARY` | Codex CLI |
| `CLAUDE_BINARY` | Claude Code CLI |
| `OPENCODE_BINARY` | OpenCode CLI |
| `UV_BINARY` | uv |
| `COLAB_PYTHON_BINARY` | Python có sẵn `colab-mcp`, thay cho venv của bridge |
| `ANTIGRAVITY_PYTHON_BINARY` | Python có sẵn Antigravity SDK |

Không đặt token hoặc API key vào các biến này.

## Cập nhật

```sh
git pull --ff-only
npm ci
npm run setup
npm run restart:bridge
```

Đợi lượt chat kết thúc trước khi chạy: `restart:bridge` từ chối khi còn tác vụ. Sau đó vào `chrome://extensions` và bấm **Reload / Tải lại** trên thẻ Colab-Buddy. Nếu dùng bản ZIP, giải nén bản mới rồi chạy ba lệnh `npm`.

Khi chuyển thư mục dự án, đổi vị trí Node hoặc ID tiện ích, hãy nạp lại thư mục `extension` và cài lại tự khởi động.

## Dừng bridge

Nhấn `Ctrl+C` trong cửa sổ đang chạy, chọn **Thiết lập → Dừng bridge** trong sidebar, hoặc chạy `node scripts/stop.mjs`.
