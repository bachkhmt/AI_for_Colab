const isColab = url => {
  try { return new URL(url).origin === 'https://colab.research.google.com'; } catch { return false; }
};
async function configure(tabId, url) {
  const enabled = isColab(url);
  const options = enabled ? { tabId, enabled, path: `sidepanel.html?tabId=${tabId}` } : { tabId, enabled };
  await chrome.sidePanel.setOptions(options).catch(() => {});
}
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
chrome.tabs.onUpdated.addListener((tabId, info, tab) => { if (info.url || info.status === 'complete') configure(tabId, tab.url); });
async function initialize() {
  const tabs = await chrome.tabs.query({ url: 'https://colab.research.google.com/*' });
  await Promise.all(tabs.map(tab => configure(tab.id, tab.url)));
}
chrome.runtime.onInstalled.addListener(initialize);
chrome.runtime.onStartup.addListener(initialize);
