# Rà soát điều khoản và giới hạn kỹ thuật

Ngày rà soát: **05/11/2026**, theo múi giờ Asia/Bangkok. Phạm vi là mã nguồn trong repository, cấu hình phát hành hiện tại và tài liệu chính thức được dẫn dưới đây. Đây là đánh giá dựa trên bằng chứng, không phải chứng nhận rằng dự án đáp ứng mọi điều khoản, hợp đồng hoặc luật áp dụng.

## Kết quả

Chưa tìm thấy tính năng mặc định có mục đích né giới hạn, chia sẻ tài khoản, bán lại runtime, mở SSH/remote desktop hoặc chạy hosting trên máy Colab. Việc tích hợp agent cục bộ với notebook có cơ sở chính thức: Google công bố Colab MCP để agent tạo, sửa và thực thi cell. Công bố đó không miễn trừ hạn chế sử dụng của Colab. [Google Developers Blog, 17/03/2026](https://developers.googleblog.com/announcing-the-colab-mcp-server-connect-any-ai-agent-to-google-colab/).

**Không thể kết luận “không vi phạm bất cứ điều khoản nào”.** Nội dung Python chạy trên runtime, dữ liệu gửi cho model, quyền của tài khoản/tổ chức và cấu hình provider nằm ngoài phần có thể bảo đảm bằng việc đọc repository. Không có kết quả kiểm thử nào chứng nhận Google sẽ không chặn hoặc sẽ gỡ chặn tài khoản.

## Điều khoản Colab

[Điều khoản bổ sung Colab](https://research.google.com/colaboratory/tos_v5.html) đưa FAQ vào chính sách sử dụng, cấm chia sẻ tài khoản, truy cập không được Google cho phép và cung cấp quyền truy cập Colab trực tiếp/gián tiếp cho bên thứ ba. Luồng hiện tại là mỗi người chạy bridge và dùng tài khoản riêng; chia sẻ notebook không đồng nghĩa với chia sẻ tài khoản hay runtime. Không biến bridge thành dịch vụ trung gian dùng tài khoản của một người để chạy job cho khách hàng.

[FAQ Colab](https://research.google.com/colaboratory/faq.html#limitations-and-restrictions) phân biệt các hoạt động bị cấm trên mọi managed runtime với các hạn chế bổ sung khi miễn phí/không có compute units dương. Số dư units không miễn các lệnh cấm chung. FAQ không giải thích chính xác ranh giới giữa MCP chính thức và mọi trường hợp thay thế giao diện notebook; không thể suy luận một ngoại lệ bao quát cho mọi workflow từ sự tồn tại của MCP.

Các đối chiếu với code:

| Hạng mục | Bằng chứng trong repository | Nhận định |
| --- | --- | --- |
| Vị trí bridge | `bridge/server.mjs`: bind `127.0.0.1`; Codex dùng stdio; OpenCode và endpoint MCP bind loopback | Không có triển khai bridge trên managed runtime trong luồng cài mặc định. Không được tự mở listener ra mạng để phục vụ bên thứ ba. |
| MCP | `bridge/runtime.mjs` ghim gói `googlecolab/colab-mcp`; `bridge/colab_worker.py` dùng API gói đó | Tên `proxy` thuộc cơ chế MCP; không có tunnel mạng ra ngoài hoặc proxy runtime tùy biến trong code dự án. |
| Chấp thuận kết nối | `extension/sidepanel.js` điều hướng tab được chọn; người dùng chấp thuận hộp thoại MCP của Colab | Luồng sử dụng chính không tự click bỏ qua hộp thoại. Script kiểm thử browser có tự click trong profile thử nghiệm; không phải hành vi extension khi sử dụng. |
| Giữ phiên | Polling trạng thái 15 giây khi sidebar hiển thị; discovery có cache 30 giây | Không chạy cell rỗng, giả lập người dùng hay tự Connect runtime để chống idle. Không có bằng chứng polling này là nguyên nhân chặn. Google không công bố đủ cơ chế phát hiện để khẳng định tác động tuyệt đối. |
| Hạn mức/tài khoản | Không có account pool, chuyển Google account hay tự mua compute | Nhiều tab chat không phải cơ chế nhân quota, nhưng người vận hành vẫn chịu giới hạn của dịch vụ. |
| Tác vụ Python | Agent có thể tạo code và, khi được cấp quyền, chạy công cụ notebook | Không có bộ phân tích chứng minh mọi code hợp lệ. Hướng dẫn agent là biện pháp giảm rủi ro, không phải hàng rào pháp lý hoàn chỉnh. |

## Kiểm soát được bổ sung

1. Quyền thực thi dùng danh sách chính xác các công cụ tài liệu đã nhận diện: `get_cells`, `list_cells`, `add_code_cell`, `add_text_cell`, `update_cell`, `delete_cell`, `move_cell`. Công cụ mới, tên tương tự hoặc `readOnlyHint` không tự được cho qua khi công tắc tắt. Đây là giới hạn quyền, không phải kết luận mọi nội dung do công cụ đó tạo ra đều được Colab cho phép.
2. Khi lỗi transport hoặc kết quả công cụ thất bại chứa đúng thông báo chặn runtime/từ chối code vì chính sách đã nhận diện, bridge đóng worker, tắt quyền thực thi và dừng các lần gọi tiếp theo của notebook đó. Lỗi chặn khi dò lại công cụ không bị nuốt để mở worker thay thế.
3. Agent được hướng dẫn tuân thủ hạn chế Colab, không làm giả hoạt động/chống idle, không né lệnh chặn bằng tài khoản, runtime hoặc thông tin xác thực khác, và dùng quy trình kháng nghị khi cần.

Giới hạn của phát hiện lỗi: bridge chỉ thấy phản hồi MCP/transport, không tự đọc mọi hộp thoại trong trang Colab. Nếu Google chỉ hiện cảnh báo trên giao diện, bridge có thể chỉ nhận timeout. Bộ nhận diện không suy luận từ HTTP 403 chung hay output thành công có trích dẫn thông báo chặn. Một lỗi do code người dùng cố tình tạo với cùng câu thông báo có thể bị coi là hạn chế; đây là lựa chọn dừng thận trọng, không phải xác thực nguồn của mọi thông báo. Trạng thái dừng này ở RAM theo notebook; nó không chứng minh tài khoản được mở lại sau restart hay sau khi người dùng bấm kết nối chủ động.

Không thêm bộ lọc từ khóa Python để tuyên bố ngăn mọi vi phạm: cách đó có thể bỏ lọt code và chặn nhầm bài học hợp lệ. Người dùng vẫn phải xem xét tác vụ thực tế trước khi chạy.

## Codex và OpenCode

`CodexRuntime` khởi chạy CLI đã cài bằng `app-server --listen stdio://`, nhận model từ `model/list`, sử dụng phiên đăng nhập do CLI quản lý và tự định danh client. Không thấy mã xuất cookie hoặc đọc file token để chia sẻ. CLI con tắt shell/unrelated integrations và dùng sandbox read-only; đây không phải cơ chế vô hiệu hóa chính sách phía model.

Tài liệu [Codex App Server — Auth endpoints](https://learn.chatgpt.com/docs/app-server#auth-endpoints) cho phép tiếp tục ứng dụng cục bộ/open-source với cơ chế đăng nhập này, đồng thời nêu cơ chế đó không dành cho dịch vụ thương mại hoặc hosted. Không coi bản hiện tại là đã sẵn sàng cho SaaS, bán quyền sử dụng hoặc trung gian tài khoản. Mô hình sử dụng khác cần phương thức xác thực được OpenAI cho phép và điều khoản tương ứng. [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/) cũng cấm chia sẻ tài khoản và né giới hạn/biện pháp bảo vệ; hợp đồng tài khoản doanh nghiệp có thể khác.

Chính sách nội dung vẫn áp dụng với prompt, code và dữ liệu. Khi rà soát theo ngày 05/11/2026, dùng [OpenAI Usage Policies bản 29/10/2025](https://openai.com/policies/usage-policies/revisions/2025-10-29/): trang hiện tại được kiểm tra ghi ngày hiệu lực 20/11/2026, sau ngày rà soát này, nên không lấy bản đó làm căn cứ cho ngày 05/11. Cần kiểm tra lại trước lần phát hành tiếp theo.

OpenCode nhận cấu hình và đăng nhập của provider từ CLI trên máy; dự án không đủ thông tin để kiểm chứng quyền sử dụng của mọi provider, gateway, plugin hoặc endpoint tự cấu hình. Việc model xuất hiện trong danh sách không phải chứng nhận thông tin đăng nhập đó phù hợp điều khoản.

Một giới hạn cụ thể đã xác minh: Claude qua OpenCode nên dùng API key hoặc cloud provider được hỗ trợ. Đăng nhập thuê bao Claude Pro/Max qua plugin của OpenCode không được coi là hợp lệ. [Tài liệu provider OpenCode](https://opencode.ai/docs/providers/#anthropic) và [quy định xác thực Anthropic](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) nêu giới hạn này. Đợt rà soát không đọc hoặc xuất token của tài khoản người dùng.

## Dữ liệu, thương hiệu và phân phối

[Tài liệu dữ liệu](privacy.md) mô tả notebook/output/tệp đính kèm đi vào ngữ cảnh model, lưu trữ bridge/CLI và việc file JSON của bridge chưa mã hóa ở tầng ứng dụng. Không hứa dữ liệu chỉ ở máy, không lưu giữ hoặc không dùng để huấn luyện. Cần quyền của chủ dữ liệu và phải tuân thủ chính sách tổ chức khi gửi nội dung sang provider AI.

Luồng phát hành hiện tại là Load unpacked, chưa có bằng chứng về một listing Chrome Web Store. Nếu đưa lên Store, cần hoàn thành chính sách riêng tư, thông tin liên hệ thật, khai báo dữ liệu, disclosure/consent và kiểm tra quyền tối thiểu theo [User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq). Tài liệu trong repository không tự đáp ứng mọi yêu cầu công bố hay consent trong giao diện. Loopback không mã hóa giữa extension và native app trên cùng máy có ngoại lệ được FAQ mô tả; điều này không miễn các yêu cầu khác.

README bổ sung thông tin đây là tiện ích độc lập. Không dùng logo Google/OpenAI hay ngụ ý được bảo chứng. Tên sản phẩm chứa nhãn hiệu vẫn cần được chủ dự án xem xét theo cách quảng bá/phân phối thực tế; lời miễn trừ không tự cấp quyền nhãn hiệu. [OpenAI Brand Guidelines](https://openai.com/brand/).

[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) ghi thành phần vendored và license metadata của dependency đã khóa. highlight.js kèm BSD-3-Clause và header bản minified; giữ cả hai trong ZIP. Dependency npm/runtime cài riêng không được bundle trong ZIP hiện tại. Nếu phân phối binary, Python environment hoặc `node_modules`, cần rà soát toàn bộ notice đi kèm. Dự án chưa có giấy phép riêng cho mã tác giả; đợt sửa không tự cấp quyền thay chủ sở hữu.

## Kiểm chứng

Kết quả kiểm tra ngày 05/11/2026:

- `npm test`: **128/128 đạt**, không bỏ qua test. Có các ca về công cụ mới có tên giống thao tác đọc, quyền thực thi, lỗi chặn tại startup/discovery/kết nối/công cụ, dừng các yêu cầu đang xếp hàng, không thử lại sau lỗi chặn và không nhầm output thành công chứa câu cảnh báo với lỗi chính sách.
- `npm audit --omit=dev --json`: **0 lỗ hổng đã biết được báo cáo** trong dependency production tại thời điểm kiểm tra. Đây không phải bảo đảm không có lỗ hổng hoặc rà soát đầy đủ chuỗi cung ứng.
- Bản ZIP được kiểm tra danh mục và nội dung sau khi đóng gói: có README, các tài liệu rà soát/dữ liệu/notice và license highlight.js; không chứa `.state/`, lịch sử, `local-config.js`, dependency cài riêng hoặc pairing key hiện tại. Kiểm tra bản phát hành không thay thế việc bảo vệ bản sao trên máy.

Không gọi runtime Colab thật, không gửi prompt đến model thật và không thử vượt lệnh chặn trong đợt kiểm chứng này. Kiểm thử không xác nhận điều khoản của hợp đồng Workspace riêng, quyền với dữ liệu, listing Store hay thông tin xác thực của từng provider.
