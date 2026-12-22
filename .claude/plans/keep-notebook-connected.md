# Giữ kết nối notebook, chỉ ngắt khi đóng sidebar

Yêu cầu của người dùng: "ko cho ngắt kết nối, cơ chế chỉ ngắt khi collapse sidebar thôi nhé".
Bằng chứng: hai lần ngắt ngày 22/12 đều là `run_code_cell` thất bại ở đúng 120.0 giây.

## Các đường đang gây ngắt và cách xử lý

| Đường | Hiện tại | Sau khi sửa |
|---|---|---|
| Cell chạy > 120 s | Python huỷ lệnh, worker thoát | Chờ tối đa 180 s rồi trả lời "cell vẫn đang chạy"; lệnh không bị huỷ, worker giữ nguyên |
| Đọc/sửa cell quá giờ (20/90 s), `tools/list` quá 8 s | Worker bị đóng | Báo lỗi `COLAB_BUSY`, worker giữ nguyên; `tools/list` quá giờ thì dùng danh sách công cụ đã biết của cùng worker |
| Lỗi "timed out" do frontend Colab trả về | Worker bị đóng | Như trên |
| Phản hồi > 8 MiB | WebSocket đóng 1009 | Worker nhận tới 64 MiB, từ chối phần > 8 MiB bằng lỗi, không ngắt |
| Ping 20 s + 20 s của `websockets` | Đóng khi máy ngủ hoặc trình duyệt chậm | `ping_interval=None` (loopback, tab chết thì TCP tự đóng) |
| Sidebar bị rớt WebSocket (1013 hàng đợi đầy, 1006) | `release` ngay | Giữ 15 s; sidebar nối lại cùng notebook thì nhận lại quyền sở hữu |
| Chrome tự giải phóng tab nền | Tab chết | `autoDiscardable: false` khi kết nối |

Vẫn ngắt (không phải hết giờ): đóng sidebar, đổi/đóng/tải lại tab Colab, dừng bridge, Colab chặn tài khoản vì chính sách, worker chết.
Người dùng bấm "Kết nối notebook" khi kết nối bị treo thì vẫn thay worker như cũ.

## Thiết kế

`bridge/colab_worker.py`
- Mỗi yêu cầu là một task riêng, không giới hạn giờ, không huỷ. Vòng đọc stdin chỉ dừng khi EOF.
- WebSocket Colab đóng: mọi yêu cầu đang chờ và yêu cầu sau nhận `COLAB_DISCONNECTED` (1009: `COLAB_OUTPUT_DISCONNECTED`). JS đóng stdin nên tiến trình thoát.

`bridge/protocol.mjs`: `timeout === null` nghĩa là không đặt timer.

`ColabWorker.request` (JS giữ mọi giới hạn giờ)
- Vẫn gửi tuần tự qua `requestChain`. Hàng đợi có hạn: `deadline` tính từ lúc nhận lệnh (180 s); quá hạn mà chưa gửi thì lỗi `COLAB_BUSY` nói rõ là chưa gửi.
- Hết giờ chờ: chuỗi được nhả, lệnh vẫn treo trong rpc. Lệnh chạy cell trả `{ stillRunning: true, content }` và vào danh sách `running`; loại khác trả lỗi `COLAB_BUSY`.
- Tổng thời gian một lệnh phải dưới 300 s: Claude MCP 600 s, fetch của Bun có thể là 300 s, OpenCode đặt 130 s → nâng lên 290 s.
- `waitForRunning()`: chờ lệnh treo cũ nhất tối đa 180 s, trả kết quả hoặc "vẫn đang chạy". Không gửi gì tới Colab.
- `stopWaiting()`: khi bấm Dừng, thôi chờ cell để không khoá ô chat.
- Kết quả về muộn vẫn được kiểm tra `colabAccessError`; nếu bị chặn thì phát `blocked` → `blockColabAccess`.
- Về muộn mà mất kết nối thật thì đóng worker như cũ.

`SidebarService`
- `colab_list_tools` thêm mục `wait_for_running_cell`; `colab_call_tool` xử lý tên này tại bridge. Không đổi `dynamicTools()` nên chat Codex cũ vẫn dùng được.
- `wait_for_running_cell` không cần quyền chạy cell vì chỉ chờ lệnh đã được phép trước đó.
- `isColabDisconnect` chỉ còn lỗi mất kết nối thật.
- `holdConnection` / `adoptConnection` cho sidebar rớt tạm thời.

`policy.mjs`: hướng dẫn trợ lý: hết giờ chờ không phải mất kết nối, không chạy lại, dùng `wait_for_running_cell`; việc dài chạy nền và ghi log.

## Tiêu chí nghiệm thu

1. Cell lâu hơn giới hạn: worker còn mở, `connected` vẫn true, `allowExecution` không đổi, lệnh chỉ gửi một lần.
2. `wait_for_running_cell` trả đúng kết quả cell khi xong; đang chạy thì báo vẫn chạy; không có gì thì nói không có.
3. Trong lúc cell treo, đọc cell vẫn đi qua trên cùng worker.
4. Đọc quá giờ không ngắt; lệnh trong hàng đợi quá hạn không được gửi.
5. Phản hồi > 8 MiB báo lỗi, lệnh sau vẫn chạy (worker Python thật).
6. WebSocket Colab đóng thật: báo mất kết nối, worker đóng, phải kết nối lại.
7. Kết quả muộn chứa lệnh chặn của Google thì khoá notebook.
8. Sidebar rớt 1013/1006 rồi nối lại: worker giữ nguyên. Đóng sidebar (1001): ngắt ngay. Hết 15 s không nối lại: ngắt.
9. Bấm Dừng khi cell đang chạy: `pendingTools` về 0, worker giữ nguyên.
10. Bấm "Kết nối notebook" khi worker treo: thay worker.

Không kiểm được ở đây: frontend Colab thật có trả lời `get_cells` trong lúc `run_code_cell` còn chạy hay không. Nếu không, lệnh đọc báo bận sau 20–90 s và kết nối vẫn giữ.
