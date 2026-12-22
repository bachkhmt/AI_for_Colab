// OpenCode 2 uses /api routes and native session events. Keep its wire format
// here so the shared sidebar runtime and notebook policy also support v1.
export function createOpenCodeV2Client({ baseUrl, directory, headers }, runtime) {
  async function request(route, { method = 'GET', body, signal = AbortSignal.timeout(30_000), location = false } = {}) {
    const url = new URL('/api' + route, baseUrl);
    if (location) url.searchParams.set('location[directory]', directory);
    const response = await fetch(url, { method, headers: { ...headers, 'Content-Type': 'application/json' }, signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.status === 204) return {};
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || data.error?.message || JSON.stringify(data));
    return data;
  }
  return {
    provider: { async list(_, options = {}) {
      const [providers, models] = await Promise.all([request('/provider', { ...options, location: true }), request('/model', { ...options, location: true })]);
      return { data: { connected: providers.data.filter(p => p.activation !== 'disabled').map(p => p.id), all: providers.data.map(provider => ({
        ...provider, models: Object.fromEntries(models.data.filter(model => model.providerID === provider.id && model.enabled && model.type !== 'image').map(model => [model.id, {
          ...model, capabilities: { toolcall: model.capabilities.tools }, variants: Object.fromEntries(model.variants.map(variant => [variant.id, {}])),
        }])),
      })) } };
    } },
    config: { async get(_, options = {}) {
      const { data } = await request('/model/default', { ...options, location: true });
      return { data: { model: data ? `${data.providerID}/${data.id}` : undefined } };
    } },
    session: {
      create: (params, options = {}) => request('/session', { ...options, method: 'POST', body: {
        title: params.title, agent: 'colab-sidebar', location: { directory },
        permissions: params.permission.map(rule => ({ action: rule.permission, resource: rule.pattern, effect: rule.action })),
      } }),
      get: ({ sessionID }, options = {}) => request('/session/' + encodeURIComponent(sessionID), options),
      delete: ({ sessionID }, options = {}) => request('/session/' + encodeURIComponent(sessionID), { ...options, method: 'DELETE' }),
      messages: ({ sessionID, limit, cursor }, options = {}) => request(`/session/${encodeURIComponent(sessionID)}/message?` +
        new URLSearchParams({ limit, ...(cursor ? { cursor } : { order: 'desc' }) }), options),
      // Stored as its own entry before the first prompt; the model is not asked.
      addContext: ({ sessionID, id, text }, options = {}) => request(`/session/${encodeURIComponent(sessionID)}/synthetic`, { ...options, method: 'POST', body: { id, text, resume: false } }),
      abort: ({ sessionID }, options = {}) => request(`/session/${encodeURIComponent(sessionID)}/interrupt`, { ...options, method: 'POST' }),
      async prompt(params, { signal } = {}) {
        const turn = runtime.turn;
        if (params.model) await request(`/session/${encodeURIComponent(params.sessionID)}/model`, { method: 'POST', signal,
          body: { model: { id: params.model.modelID, providerID: params.model.providerID, ...(params.variant ? { variant: params.variant } : {}) } } });
        if (turn.interrupted || signal.aborted) throw new Error('Đã dừng.');
        let abort;
        const completed = new Promise((resolve, reject) => {
          turn.completeV2 = resolve;
          abort = () => reject(new Error('Đã ngắt lượt OpenCode.'));
          signal.addEventListener('abort', abort, { once: true });
        });
        completed.catch(() => {});
        try {
          await request(`/session/${encodeURIComponent(params.sessionID)}/prompt`, { method: 'POST', signal, body: {
            text: params.parts.filter(part => part.type === 'text').map(part => part.text).join('\n\n'),
            files: params.parts.filter(part => part.type === 'file').map(part => ({ uri: part.url })),
          } });
          await completed;
          return { data: { info: { error: turn.error }, parts: [] } };
        } finally { signal.removeEventListener('abort', abort); }
      },
    },
    event: { async subscribe(_, { signal }) {
      async function* stream() {
        const response = await fetch(new URL('/api/event', baseUrl), { headers, signal });
        if (!response.ok) throw new Error(`OpenCode event stream: HTTP ${response.status}`);
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader(); let pending = '';
        try {
          while (true) {
            const { done, value } = await reader.read(); if (done) return;
            pending = (pending + value).replace(/\r\n/g, '\n');
            if (pending.length > 4_000_000) throw new Error('OpenCode event stream exceeded its buffer limit.');
            let end;
            while ((end = pending.indexOf('\n\n')) !== -1) {
              const block = pending.slice(0, end); pending = pending.slice(end + 2);
              const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
              if (!data) continue;
              let event = JSON.parse(data); if (typeof event === 'string') event = JSON.parse(event);
              yield event;
            }
          }
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      }
      return { stream: stream() };
    } },
  };
}
