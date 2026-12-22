// The side panel cannot show Chrome's microphone prompt. A permission granted in this
// window belongs to the whole extension, so the side panel can use it afterwards.
const $ = id => document.getElementById(id);

async function ask() {
  $('retry').hidden = true; $('settings').hidden = true;
  $('status').textContent = 'Chọn Cho phép trong hộp thoại của Chrome.';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    $('status').textContent = 'Đã cho phép. Quay lại sidebar và bấm nút micro để nói.';
    setTimeout(() => window.close(), 1500);
  } catch (error) {
    const missing = error.name === 'NotFoundError';
    const { state } = await navigator.permissions.query({ name: 'microphone' }).catch(() => ({}));
    $('status').textContent = missing ? 'Không tìm thấy micro. Cắm hoặc bật micro rồi bấm Hỏi lại.'
      : state === 'denied' ? 'Micro đang bị chặn cho tiện ích này. Bấm Mở cài đặt quyền, đổi Micro thành Cho phép, rồi bấm Hỏi lại.'
        : state === 'granted' ? 'Chrome chưa mở được micro. Kiểm tra quyền micro của Chrome trong cài đặt hệ điều hành (macOS: Quyền riêng tư & Bảo mật → Micrô) rồi bấm Hỏi lại.'
          : 'Bạn chưa chọn Cho phép. Bấm Hỏi lại để Chrome hỏi lần nữa.';
    $('retry').hidden = false;
    $('settings').hidden = state !== 'denied';
  }
}
$('retry').addEventListener('click', ask);
$('settings').addEventListener('click', () => chrome.tabs.create({
  url: 'chrome://settings/content/siteDetails?site=' + encodeURIComponent(location.origin) }));
ask();
