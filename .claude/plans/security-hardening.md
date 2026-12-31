# Vá bảo mật trước khi public (T2)

Working tree đang có thay đổi chưa commit của người dùng (README, python-env, sidepanel, package...). Giữ nguyên, chỉ thêm. Không commit.

## 1. Bí mật trong dự án (`bridge/secrets.mjs`)
Hai quy tắc, tách khỏi phần đọc file:
- File chuyên chứa thông tin đăng nhập (theo tên, thư mục tuyệt đối, hoặc có khóa PEM): từ chối. Thư mục như `~/.ssh` không làm dự án được; chỉ cặp `.codex/worktrees` đầu tiên được miễn.
- Mọi file khác: che giá trị bí mật (token theo định dạng của nhà cung cấp, mật khẩu trong URL, literal gán cho tên bí mật) và báo số chỗ đã che. Code quanh đó giữ nguyên.
- Lặp trong regex có giới hạn, để văn bản 64 KiB cố tình gây chậm không treo bridge.

## 2. Cô lập Codex (`CodexRuntime`)
- Một cơ chế: trước `thread/start|resume|fork`, hỏi `config/read` rồi tắt mọi MCP server trong `config` của thread đó. Đã đo: Codex chỉ khởi chạy MCP trong thread và đọc lại config.toml cho mỗi thread, nên tắt ở mức tiến trình vừa thừa vừa không đủ.
- `features.plugins=false`, `features.apps=false` ở mức tiến trình. Chat không có dự án cũng đánh dấu thư mục làm việc và thư mục cha là untrusted.
- Không đọc được cấu hình thì không mở chat.
- `JsonProcess` không đưa stderr vào thông báo lỗi; lỗi có mã `PROCESS_EXITED`.
- `close()` trong lúc đang tìm file chạy thì không sinh tiến trình.

## 3. Dependency
- `ws` >= 8.23.4. Bridge chỉ nạp `@opencode-ai/sdk/v2/client`, entry không kéo theo `cross-spawn`; `overrides` nâng `cross-spawn` lên 7.1.2, bản vá tương thích (bản 8 bỏ default export mà SDK cần).
- `google-antigravity==0.1.24`; một mốc ngày `PACKAGES_EXCLUDE_NEWER` cho cả hai venv trên mọi nền tảng. Venv trên Windows dựng lại một lần.

## 4. Quyền file (`bridge/private-files.mjs`)
- `setup` và bridge lúc khởi động dùng chung `protectInstallation`, nên bản cài cũ được siết mà không cần chạy lại setup.

## Tiêu chí nghiệm thu
- AC1 File bí mật bị từ chối, khóa trong file thường bị che, code bình thường không đổi, worktree Codex dùng được → test.
- AC2 Mọi tên server đều bị tắt ở cả ba cách mở thread, kể cả server thêm sau khi bridge chạy → test với codex giả và đo với Codex thật.
- AC3 `npm audit` không còn cảnh báo → lệnh.
- AC4 File 0644 có sẵn thành 0600 sau setup hoặc sau khi bridge khởi động, token giữ nguyên → test.
- AC5 Spec cả hai venv có mốc ngày trên mọi nền tảng, phân giải được cho Windows → test và `uv pip compile`.
- AC6 docs/privacy.md, README khớp hành vi; toàn bộ test xanh.

## Ngoài phạm vi
Trợ lý ghi được vào cell mà không cần bật quyền chạy cell (thiết kế sản phẩm); cài đặt GitHub.
