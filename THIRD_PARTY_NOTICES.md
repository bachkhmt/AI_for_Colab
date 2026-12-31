# Thành phần bên thứ ba

Đối chiếu ngày 05/11/2026 với `package-lock.json` và các file được đóng gói. Tài liệu này không cấp phép cho mã nguồn riêng của dự án và không thay thế giấy phép gốc của từng thành phần.

## Mã được chép vào repository và ZIP

| Thành phần | Phiên bản | Giấy phép | Nơi giữ thông báo gốc |
| --- | --- | --- | --- |
| [highlight.js](https://github.com/highlightjs/highlight.js) | 11.11.1 | BSD-3-Clause | `extension/vendor/highlightjs/LICENSE` và header trong `highlight.min.js` |
| [KaTeX](https://github.com/KaTeX/KaTeX) (mã, CSS và phông woff2) | 0.19.6 | MIT | `extension/vendor/katex/LICENSE` |

`katex.min.css` chỉ khác bản gốc ở chỗ bỏ các đường dẫn phông woff và ttf không dùng. Giữ nguyên cả header bản minified và các file LICENSE khi phân phối extension, ZIP hoặc bản sửa đổi. Không dùng tên tác giả/thành phần để ngụ ý bảo chứng. Không có thư viện giao diện bên ngoài khác được bundle trong extension hiện tại.

## Dependency tải qua npm

Bản ZIP chứa manifest/lockfile để người dùng chạy `npm ci`, không chứa `node_modules`. Các nhãn dưới đây lấy từ metadata của phiên bản đã khóa; license và notice trong gói cài đặt vẫn là tài liệu áp dụng.

| Thành phần | Phiên bản trong lockfile | Giấy phép khai báo |
| --- | --- | --- |
| `@opencode-ai/sdk` | 1.19.5 | MIT |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 |
| `ws` | 8.22.1 | MIT |
| `yauzl` | 3.4.0 | MIT |
| `cross-spawn` | 7.0.6 | MIT |
| `path-key` | 3.1.1 | MIT |
| `shebang-command` | 2.0.0 | MIT |
| `shebang-regex` | 3.0.0 | MIT |
| `pend` | 1.2.0 | MIT |
| `which` | 2.0.2 | ISC |
| `isexe` | 2.0.0 | ISC |
| `@napi-rs/canvas` và các gói binary theo nền tảng, tùy chọn | 1.1.0 | MIT theo metadata npm; giữ cả notice của thành phần native được phân phối |

`playwright`/`playwright-core` 1.64.1 là dependency phát triển khai báo Apache-2.0 trong lockfile, dùng cho kiểm thử. Browser tải riêng có giấy phép/notice riêng. Kiểm tra lại inventory khi cập nhật lockfile. Nếu đóng gói kèm dependency, executable, font, WASM hoặc binary native, phải bổ sung các license/notice tương ứng của bản phân phối đó; bảng trên không xác nhận đã rà soát mọi thành phần nằm bên trong binary tải ngoài.

## Thành phần được gọi hoặc tải riêng

- [Google Colab MCP](https://github.com/googlecolab/colab-mcp), ghim commit `b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1`: [Apache-2.0](https://github.com/googlecolab/colab-mcp/blob/b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1/LICENSE). Worker import API của gói được cài bằng `uv` vào persistent virtualenv cục bộ trong `.state/venv-colab`; ZIP không bundle mã gói hay Python environment.
- Codex CLI/app-server, OpenCode CLI, Node.js, uv, Git và Chrome/Chromium được cài riêng. Giấy phép phần mềm không thay thế điều khoản tài khoản, nhà cung cấp model hoặc Colab.
- Không kèm API key, phiên đăng nhập, `.state/` hoặc `extension/local-config.js` trong ZIP phát hành.

Repository hiện chưa có giấy phép cấp quyền riêng cho mã do tác giả dự án viết. Việc có thể xem mã công khai không tự đồng nghĩa với giấy phép open source. Chủ sở hữu cần chọn giấy phép trước khi quảng bá hoặc phân phối mã của mình dưới một giấy phép cụ thể; đợt rà soát này không tự chọn thay.
