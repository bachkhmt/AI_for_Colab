const isColab = url => {
  try { return new URL(url).origin === 'https://colab.research.google.com'; } catch { return false; }
};
async function configure(tabId, url) {
  await chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: isColab(url) }).catch(() => {});
}
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
chrome.tabs.onUpdated.addListener((tabId, info, tab) => { if (info.url || info.status === 'complete') configure(tabId, tab.url); });
chrome.tabs.onActivated.addListener(async ({ tabId }) => { const tab = await chrome.tabs.get(tabId).catch(() => null); if (tab) configure(tabId, tab.url); });
async function initialize() {
  for (const tab of await chrome.tabs.query({})) await configure(tab.id, tab.url);
}
chrome.runtime.onInstalled.addListener(initialize);
chrome.runtime.onStartup.addListener(initialize);
