const bindings = new WeakMap();

export function renderChatTabs(container, session, { disabled = false, onSelect, onClose } = {}) {
  let binding = bindings.get(container);
  if (!binding) {
    binding = {};
    container.addEventListener('keydown', event => {
      const tabs = [...container.querySelectorAll('[role="tab"]')].filter(button => !button.disabled);
      const current = tabs.indexOf(event.target);
      if (current < 0) return;
      if ((event.key === 'Delete' || event.key === 'Backspace') && binding.onClose) {
        event.preventDefault(); binding.onClose(tabs[current].dataset.chatId); return;
      }
      let index;
      if (event.key === 'ArrowRight') index = (current + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') index = (current + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') index = 0;
      else if (event.key === 'End') index = tabs.length - 1;
      else return;
      event.preventDefault(); tabs[index].focus(); tabs[index].click();
    });
    bindings.set(container, binding);
  }
  binding.onSelect = onSelect;
  binding.onClose = onClose;
  const existing = new Map([...container.children].map(item => [item.dataset.chatId, item]));
  let previous;
  for (const tab of session?.chatTabs || []) {
    let wrapper = existing.get(tab.id);
    let button, close;
    if (!wrapper) {
      wrapper = document.createElement('div'); wrapper.className = 'chat-tab'; wrapper.setAttribute('role', 'presentation');
      wrapper.dataset.chatId = tab.id;
      button = document.createElement('button'); button.type = 'button'; button.setAttribute('role', 'tab');
      button.dataset.chatId = tab.id; button.id = 'chat-tab-' + tab.id;
      button.setAttribute('aria-controls', 'conversation');
      button.addEventListener('click', () => binding.onSelect?.(tab.id));
      close = document.createElement('button'); close.type = 'button'; close.className = 'chat-tab-close';
      close.tabIndex = -1; close.textContent = '×';
      close.addEventListener('click', () => binding.onClose?.(tab.id));
      wrapper.append(button, close);
    } else {
      [button, close] = wrapper.children;
    }
    button.textContent = tab.title; button.title = tab.title;
    button.disabled = disabled;
    close.hidden = !onClose;
    close.disabled = disabled;
    close.setAttribute('aria-label', `Ẩn ${tab.title}`);
    const selected = tab.id === session.chatId;
    button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
    const expected = previous ? previous.nextSibling : container.firstChild;
    if (wrapper !== expected) container.insertBefore(wrapper, expected);
    previous = wrapper; existing.delete(tab.id);
  }
  for (const wrapper of existing.values()) wrapper.remove();
  container.hidden = !session?.chatTabs?.length;
}
