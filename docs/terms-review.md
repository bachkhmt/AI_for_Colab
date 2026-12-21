# Rà soát điều khoản và giới hạn kỹ thuật

Ngày rà soát: **05/11/2026**, theo múi giờ Asia/Bangkok. Phạm vi là mã nguồn trong repository, cấu hình phát hành hiện tại và tài liệu chính thức được dẫn dưới đây. Đây là đánh giá dựa trên bằng chứng, không phải chứng nhận rằng dự án đáp ứng mọi điều khoản, hợp đồng hoặc luật áp dụng.

## Bổ sung macOS và chính sách Google — 07/11/2026

Đã đối chiếu lại [FAQ Colab](https://research.google.com/colaboratory/faq.html#limitations-and-restrictions), [điều khoản bổ sung Colab](https://research.google.com/colaboratory/tos_v5.html), [repository MCP của Google](https://github.com/googlecolab/colab-mcp), [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), [User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) và [yêu cầu Manifest V3](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements). Các nhận xét Codex/provider phía dưới giữ ngày rà soát ban đầu; đợt bổ sung này tập trung macOS, Colab và Chrome.

- macOS dùng host Native Messaging cục bộ với đường dẫn tuyệt đối, wrapper thực thi cố định và allowlist ID chính xác; không nâng quyền, không thêm dịch vụ đăng nhập, không chỉnh chính sách bảo vệ Chrome hay tự cấp quyền mạng cục bộ của Colab. Người dùng vẫn phải chấp thuận hộp thoại kết nối/quyền do Colab/Chrome yêu cầu.
- Tiện ích dùng Manifest V3, mã JavaScript đóng gói tại chỗ, CSP `script-src 'self'`, không tải script thực thi từ model/CDN, không `eval` phản hồi, không chèn code vào trang Colab. Code notebook được thực hiện qua MCP cục bộ theo thao tác của người dùng; không thực thi trong ngữ cảnh extension.
- Quyền hiện có phục vụ sidebar, lưu tùy chọn, thao tác tab Colab và Native Messaging; phạm vi host chỉ Colab và loopback. Không thêm `debugger`, `cookies`, `scripting`, quyền đọc mọi website hoặc cơ chế tắt bảo mật trình duyệt. Thông báo trong màn hình bắt đầu nêu rõ dữ liệu gửi tới provider AI và lịch sử lưu trên máy.
- Giữ nguyên chặn thực thi mặc định, danh sách công cụ tài liệu chính xác, dừng worker sau lỗi chính sách đã nhận diện và không tự chạy lại thao tác timeout. Không có cơ chế giữ runtime Colab sống bằng hoạt động giả. MCP chính thức không miễn hạn chế runtime, tài khoản, hạn mức hoặc quyền dữ liệu.
- Việc chạy trực tiếp wrapper và kiểm thử mô phỏng không chứng minh mọi notebook sẽ tuân thủ chính sách. Phát hành Chrome Web Store vẫn cần URL chính sách riêng tư, liên hệ thật, khai báo dữ liệu và disclosure/consent phù hợp cách phân phối; chưa có phê duyệt Store trong phạm vi này.

Kiểm chứng trên macOS ngày 07/11: `npm test` đạt **145/145**, không bỏ qua test; gồm wrapper native thật với PATH tối thiểu, đường dẫn đặc biệt, allowlist và vòng đời bridge trong bản cài tạm. Windows được kiểm tra bằng mock, chưa chạy trên máy Windows thật. `npm ci` báo 0 lỗ hổng đã biết; ZIP được giải nén và kiểm tra đủ helper/tài liệu/license, không chứa pairing key thực tế, lịch sử hoặc metadata macOS. Rà soát diff độc lập đã hoàn tất sau khi sửa tính di động của fixture kiểm thử. Không chạy cell Colab hoặc gửi prompt tới model thật.

## Kết quả

Chưa tìm thấy tính năng mặc định có mục đích né giới hạn, chia sẻ tài khoản, bán lại runtime, mở SSH/remote desktop hoặc chạy hosting trên máy Colab. Việc tích hợp agent cục bộ với notebook có cơ sở chính thức: Google công bố Colab MCP để agent tạo, sửa và thực thi cell. Công bố đó không miễn trừ hạn chế sử dụng của Colab. [Google Developers Blog, 17/03/2026](https://developers.googleblog.com/announcing-the-colab-mcp-server-connect-any-ai-agent-to-google-colab/).

**Không thể kết luận “không vi phạm bất cứ điều khoản nào”.** Nội dung Python chạy trên runtime, dữ liệu gửi cho model, quyền của tài khoản/tổ chức và cấu hình provider nằm ngoài phần có thể bảo đảm bằng việc đọc repository. Không có kết quả kiểm thử nào chứng nhận Google sẽ không chặn hoặc sẽ gỡ chặn tài khoản.

## Điều khoản Colab

Đối chiếu lại ngày 24/11/2026. Điều khoản bổ sung Colab hiện hành có ngày sửa đổi 13/08/2026. Điều khoản áp dụng các hạn chế trong FAQ và cấm chia sẻ quyền truy cập tài khoản, truy cập ngoài phương thức Google cho phép, hoặc cung cấp quyền truy cập Colab trực tiếp hay gián tiếp cho bên thứ ba. Bản phát hành này dành cho từng người cài bridge trên máy của mình và kết nối notebook bằng tài khoản của mình. [Điều khoản bổ sung Colab](https://research.google.com/colaboratory/intl/vi/tos_v6.html).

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

### Claude (bổ sung 22/12/2026)

`ClaudeRuntime` chạy binary Claude Code nguyên bản do người dùng cài và tự đăng nhập, ở chế độ headless. Không dùng Agent SDK, không có màn hình đăng nhập Claude trong tiện ích, không đọc hoặc chuyển tiếp token. [Quy định Anthropic](https://code.claude.com/docs/en/legal-and-compliance) không cho nhà phát triển bên thứ ba đưa đăng nhập Claude.ai vào ứng dụng của mình hoặc định tuyến yêu cầu qua thuê bao thay người dùng; đồng thời nêu người dùng cuối vẫn được đăng nhập vào binary Claude Code nguyên bản bằng thuê bao của chính họ. Cách tích hợp hiện tại dựa trên ý thứ hai và chỉ dành cho sử dụng cục bộ với tài khoản riêng; đây là cách hiểu của dự án, không phải xác nhận của Anthropic. Phân phối sản phẩm có chạy Claude Code còn phải theo Commercial Terms. Cần rà soát lại nếu đổi mô hình sử dụng.

## Dữ liệu, thương hiệu và phân phối

[Tài liệu dữ liệu](privacy.md) mô tả notebook/output/tệp đính kèm đi vào ngữ cảnh model, lưu trữ bridge/CLI và việc file JSON của bridge chưa mã hóa ở tầng ứng dụng. Không hứa dữ liệu chỉ ở máy, không lưu giữ hoặc không dùng để huấn luyện. Cần quyền của chủ dữ liệu và phải tuân thủ chính sách tổ chức khi gửi nội dung sang provider AI.

ZIP phát hành chứa mã nguồn để người dùng chạy `npm run setup` và cài extension bằng **Load unpacked**. Lệnh setup tạo pairing key riêng cho từng máy và ghi `extension/local-config.js` vào bản cài cục bộ. Để chuẩn bị bản Chrome Web Store, cần ghép cặp từ bản tiện ích đã cài, đặt `manifest.json` ở gốc ZIP, công bố URL chính sách riêng tư và hoàn thành các khai báo dữ liệu, quyền và sự đồng ý theo luồng phân phối. [Hướng dẫn chuẩn bị tiện ích](https://developer.chrome.com/docs/webstore/prepare) · [User Data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).

README bổ sung thông tin đây là tiện ích độc lập. Không dùng logo Google/OpenAI hay ngụ ý được bảo chứng. Tên sản phẩm chứa nhãn hiệu vẫn cần được chủ dự án xem xét theo cách quảng bá/phân phối thực tế; lời miễn trừ không tự cấp quyền nhãn hiệu. [OpenAI Brand Guidelines](https://openai.com/brand/).

[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) ghi thành phần vendored và license metadata của dependency đã khóa. highlight.js kèm BSD-3-Clause và header bản minified; giữ cả hai trong ZIP. Dependency npm/runtime cài riêng không được bundle trong ZIP hiện tại. Nếu phân phối binary, Python environment hoặc `node_modules`, cần rà soát toàn bộ notice đi kèm. Dự án chưa có giấy phép riêng cho mã tác giả; đợt sửa không tự cấp quyền thay chủ sở hữu.

## Kiểm chứng

Kết quả kiểm tra ngày 05/11/2026:

- `npm test`: **128/128 đạt**, không bỏ qua test. Có các ca về công cụ mới có tên giống thao tác đọc, quyền thực thi, lỗi chặn tại startup/discovery/kết nối/công cụ, dừng các yêu cầu đang xếp hàng, không thử lại sau lỗi chặn và không nhầm output thành công chứa câu cảnh báo với lỗi chính sách.
- `npm audit --omit=dev --json`: **0 lỗ hổng đã biết được báo cáo** trong dependency production tại thời điểm kiểm tra. Đây không phải bảo đảm không có lỗ hổng hoặc rà soát đầy đủ chuỗi cung ứng.
- Bản ZIP được kiểm tra danh mục và nội dung sau khi đóng gói: có README, các tài liệu rà soát/dữ liệu/notice và license highlight.js; không chứa `.state/`, lịch sử, `local-config.js`, dependency cài riêng hoặc pairing key hiện tại. Kiểm tra bản phát hành không thay thế việc bảo vệ bản sao trên máy.

Không gọi runtime Colab thật, không gửi prompt đến model thật và không thử vượt lệnh chặn trong đợt kiểm chứng này. Kiểm thử không xác nhận điều khoản của hợp đồng Workspace riêng, quyền với dữ liệu, listing Store hay thông tin xác thực của từng provider.
