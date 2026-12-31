# Phát triển

[Về README](../README.md)

## Cấu trúc

| Đường dẫn | Vai trò |
| --- | --- |
| `extension/` | Tiện ích Chrome Manifest V3: sidebar, hiển thị Markdown, giọng nói |
| `bridge/server.mjs` | WebSocket cục bộ, xác thực và định tuyến yêu cầu |
| `bridge/runtime.mjs` | Phiên chat, chính sách công cụ notebook, Codex, worker Colab |
| `bridge/*-runtime.mjs` | Claude, OpenCode và Antigravity |
| `bridge/colab_worker.py` | Kết nối Google Colab MCP |
| `bridge/policy.mjs`, `bridge/secrets.mjs` | Quyền chạy cell; quy tắc bảo vệ bí mật |
| `scripts/` | Cài đặt, đóng gói, smoke test và benchmark |
| `tests/` | Bộ test tự động |

Bridge nghe tại `127.0.0.1:8766`. Codex app-server giao tiếp qua stdio; Claude, OpenCode và Antigravity gọi công cụ qua endpoint MCP cục bộ có token riêng. Tất cả đi qua cùng một lớp kiểm soát trong `SidebarService`. Tham khảo [Codex app-server](https://learn.chatgpt.com/docs/app-server), [OpenCode Server API](https://opencode.ai/docs/server/) và [Google Colab MCP](https://github.com/googlecolab/colab-mcp).

## Kiểm thử

```sh
npx playwright install chromium
npm test
```

`npm test` dùng notebook và model giả lập, không cần tài khoản AI.

Các bài thử dưới đây dùng thành phần thật. Cột cuối cho biết bài nào tốn lượt gọi model.

| Lệnh | Nội dung | Gọi model thật |
| --- | --- | --- |
| `npm run test:claude` | Claude Code CLI thật, API giả lập trên localhost | Không |
| `npm run test:opencode` | OpenCode CLI thật, model và notebook giả lập | Không |
| `npm run test:live -- --turn` | Codex app-server và Colab MCP thật, notebook giả lập | Có, một lượt |
| `npm run test:ui` | Tiện ích trên Chromium; thêm `-- --colab` để đọc notebook công khai trên Colab. Dừng bridge trước vì dùng cùng cổng | Có, một lượt |
| `npm run test:colab` | Kết nối notebook trống công khai trong hồ sơ Chromium sạch | Không |
| `npm run test:autostart` | Bộ khởi động trên Windows. Cần đã cài tự khởi động và bridge đang dừng | Không |
| `npm run test:writer` | Phục hồi khóa ghi bằng hai app-server thật | Không |
| `node scripts/smoke-timeout.mjs` | Worker Python thật với cell chạy lâu và output quá lớn | Không |

## Benchmark

```sh
npm run bench:sidebar -- optimized
npm run bench:storage
npm run bench:attachments -- optimized
```

Thay `optimized` bằng `baseline` ở lệnh cuối để so với trích xuất trên luồng chính. Các benchmark không gọi model và không dùng file của người dùng. Kết quả đã đo và giới hạn phép đo: [docs/performance.md](performance.md).

## Thêm nhà cung cấp

Làm theo ghi chú trong [`bridge/providers.mjs`](../bridge/providers.mjs). Nhà cung cấp mới nhận ngữ cảnh từ bộ nhớ chuyển tiếp chung, nên không cần biết các nhà cung cấp khác. Hàm đọc lịch sử gốc trong [`bridge/native-history.mjs`](../bridge/native-history.mjs) là tùy chọn.

## Lưu trữ

Mỗi notebook có một file trong `.state/sessions/`, danh mục nằm ở `.state/sessions-index.json`, các tab không hoạt động nằm trong `.state/chats/`. File `.state/sessions.json` của bản cũ được chuyển đổi khi bridge khởi động và giữ nguyên làm bản phục hồi. Khi sao lưu, chép cả thư mục `.state/`.

Bridge nạp lịch sử khi mở notebook và giữ tối đa 5 lịch sử không hoạt động trong RAM.

## Đóng gói

```sh
npm run package
```

Lệnh tạo `dist/colab-codex-sidebar.zip`, không kèm `.state/` và `extension/local-config.js`.
