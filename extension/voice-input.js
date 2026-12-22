// Dictation into a text box with the browser's speech recognition. Words appear while they are
// spoken; nothing is sent. Any edit by the user ends the dictation, so speech never overwrites it.
const LANGUAGE = 'vi-VN';
const STOP_TIMEOUT_MS = 2000;
// Chrome ends a session after some seconds of silence or a short network problem. Listening goes on
// through both, but the microphone does not stay on for ever.
const SILENCE_LIMIT_MS = 60_000;
const NETWORK_RETRIES = 3;
const MICROPHONE_HELP = 'Chưa dùng được micro. Kiểm tra quyền micro của tiện ích, và của Chrome trong cài đặt hệ điều hành (macOS: Quyền riêng tư & Bảo mật → Micrô).';
const FAILURES = {
  'not-allowed': MICROPHONE_HELP,
  'service-not-allowed': 'Trình duyệt này không cho phép nhận giọng nói. Dùng Google Chrome để nhập bằng giọng nói.',
  'audio-capture': 'Không tìm thấy micro. Cắm hoặc bật micro rồi thử lại.',
  network: 'Không kết nối được dịch vụ nhận giọng nói của Google. Kiểm tra mạng rồi thử lại.',
  'language-not-supported': 'Trình duyệt này chưa hỗ trợ nhận giọng nói tiếng Việt. Dùng Google Chrome để nhập bằng giọng nói.',
};

export class VoiceInput {
  constructor({ prompt, onChange = () => {}, onEnd = () => {}, Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition }) {
    Object.assign(this, { prompt, onChange, onEnd, Recognition, dictation: null });
    // Both run before the user's own text, or an input method, changes the box.
    for (const type of ['beforeinput', 'compositionstart']) prompt.addEventListener(type, () => this.finish());
  }
  get supported() { return typeof this.Recognition === 'function'; }
  get active() { return Boolean(this.dictation); }

  start() {
    if (this.dictation || !this.supported) return;
    const { prompt } = this;
    prompt.focus();
    const { value, selectionStart: start, selectionEnd: end } = prompt;
    this.dictation = { original: value, before: value.slice(0, start), after: value.slice(end), selection: [start, end],
      settled: '', spoken: '', inserted: '', written: value, writtenSelection: [start, end],
      stopping: false, heardAt: Date.now(), networkFailures: 0 };
    this.listen(this.dictation);
    this.onChange();
  }

  listen(dictation) {
    const recognition = dictation.recognition = new this.Recognition();
    // Events of an ended session can still arrive.
    const current = () => this.dictation === dictation && dictation.recognition === recognition;
    let heard = false, failure;
    dictation.waiting = false;
    recognition.lang = LANGUAGE; recognition.continuous = true; recognition.interimResults = true;
    recognition.onresult = ({ results }) => {
      if (!current()) return;
      const words = Array.from(results, result => result[0].transcript.trim()).filter(Boolean).join(' ');
      if (words) { heard = true; dictation.heardAt = Date.now(); dictation.networkFailures = 0; }
      this.write(dictation, [dictation.settled, words].filter(Boolean).join(' '));
    };
    recognition.onerror = ({ error }) => { if (current()) failure = error || 'unknown'; };
    recognition.onend = () => {
      if (!current()) return;
      dictation.settled = dictation.spoken;
      const retry = failure === 'network' ? ++dictation.networkFailures <= NETWORK_RETRIES
        : (!failure || failure === 'no-speech') && Date.now() - dictation.heardAt < SILENCE_LIMIT_MS;
      if (dictation.stopping || !retry) { this.complete(dictation, dictation.stopping ? undefined : failure); return; }
      if (heard && !failure) { this.listen(dictation); return; }
      dictation.waiting = true;
      dictation.timer = setTimeout(() => { if (this.dictation === dictation) this.listen(dictation); }, failure === 'network' ? 1000 : 250);
    };
    try { recognition.start(); }
    catch { this.complete(dictation, 'unknown'); }
  }

  unchanged({ written, writtenSelection: [start, end] }) {
    return this.prompt.value === written && this.prompt.selectionStart === start && this.prompt.selectionEnd === end;
  }

  write(dictation, spoken) {
    const { prompt } = this, { before, after } = dictation;
    if (!spoken && !dictation.spoken) return;
    if (!this.unchanged(dictation)) { this.finish(); return; }
    dictation.spoken = spoken;
    let text = /(?:^|[.!?…\n])\s*$/.test(before) ? spoken.charAt(0).toLocaleUpperCase('vi') + spoken.slice(1) : spoken;
    if (text && before && !/\s$/.test(before)) text = ' ' + text;
    if (text && after && !/^[\s.,;:!?…)]/.test(after)) text += ' ';
    if (prompt.maxLength >= 0) text = text.slice(0, Math.max(0, prompt.maxLength - before.length - after.length));
    dictation.inserted = text;
    prompt.value = dictation.written = before + text + after;
    const caret = before.length + text.length;
    dictation.writtenSelection = [caret, caret];
    prompt.setSelectionRange(caret, caret);
    if (!after) prompt.scrollTop = prompt.scrollHeight;
    this.onChange();
  }

  // Waits for the last words. A second call, or a recognizer that never answers, ends it at once.
  stop() {
    const { dictation } = this;
    if (!dictation) return;
    const now = () => { if (this.dictation !== dictation) return; this.finish(); this.makeUndoable(dictation); };
    // Between two sessions there are no last words to wait for.
    if (dictation.stopping || dictation.waiting) { now(); return; }
    dictation.stopping = true;
    dictation.timer = setTimeout(now, STOP_TIMEOUT_MS);
    dictation.recognition.stop();
    this.onChange();
  }

  // Keeps the text as it is now and drops anything that is still being recognized.
  finish() {
    const { dictation } = this;
    if (!dictation) return;
    this.dictation = null;
    clearTimeout(dictation.timer);
    dictation.recognition.abort();
    this.onChange();
  }

  complete(dictation, failure) {
    this.dictation = null;
    clearTimeout(dictation.timer);
    this.makeUndoable(dictation);
    this.onChange();
    if (FAILURES[failure]) this.onEnd({ error: FAILURES[failure] });
    else if (dictation.inserted || dictation.stopping) this.onEnd({});
    else this.onEnd(!failure || failure === 'no-speech' ? { silent: true } : { error: 'Nhận giọng nói đã dừng. Bấm nút micro để thử lại.' });
  }

  // Values set by a script cannot be undone; one browser edit lets Ctrl+Z remove the dictated text.
  makeUndoable(dictation) {
    const { prompt } = this, { inserted, original, written, selection, writtenSelection } = dictation;
    if (!inserted || document.activeElement !== prompt || !this.unchanged(dictation)) return;
    prompt.value = original;
    prompt.setSelectionRange(...selection);
    document.execCommand('insertText', false, inserted);
    if (prompt.value !== written) { prompt.value = written; prompt.setSelectionRange(...writtenSelection); }
  }
}
