const bindings = new WeakMap();

export function renderChatTabs(container, session, { disabled = false, onSelect } = {}) {
  let binding = bindings.get(container);
  if (!binding) {
    binding = {};
    container.addEventListener('keydown', event => {
      const tabs = [...container.querySelectorAll('[role="tab"]')].filter(button => !button.disabled);
      const current = tabs.indexOf(event.target);
      if (current < 0) return;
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
  const existing = new Map([...container.children].map(button => [button.dataset.chatId, button]));
  let previous;
  for (const tab of session?.chatTabs || []) {
    let button = existing.get(tab.id);
    if (!button) {
      button = document.createElement('button'); button.type = 'button'; button.setAttribute('role', 'tab');
      button.dataset.chatId = tab.id; button.id = 'chat-tab-' + tab.id;
      button.setAttribute('aria-controls', 'conversation');
      button.addEventListener('click', () => binding.onSelect?.(tab.id));
    }
    button.textContent = tab.title; button.title = tab.title;
    button.disabled = disabled;
    const selected = tab.id === session.chatId;
    button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
    const expected = previous ? previous.nextSibling : container.firstChild;
    if (button !== expected) container.insertBefore(button, expected);
    previous = button; existing.delete(tab.id);
  }
  for (const button of existing.values()) button.remove();
  container.hidden = !session?.chatTabs?.length;
}
