// A toolbar popup can send a message without tab or document metadata. The
// message listener already authenticates the extension ID, popup URL and frame.
export async function recoveryWindow(api: Pick<typeof chrome, 'windows'|'runtime'>, sender: chrome.runtime.MessageSender, windowId: number) {
  const popupUrl = api.runtime.getURL('popup/index.html');
  if (sender.url !== popupUrl || sender.id !== api.runtime.id) return;
  const window = await api.windows.get(windowId);
  if (window.id !== windowId || window.type !== 'normal') return;
  if (sender.tab) {
    if (sender.tab.windowId === windowId && sender.tab.incognito === window.incognito) return window;
    return;
  }
  const contexts = await api.runtime.getContexts({
    contextTypes: ['POPUP'], documentUrls: [popupUrl],
    ...(sender.documentId ? {documentIds: [sender.documentId]} : {}),
  });
  if (contexts.length !== 1) return;
  const [popup] = contexts;
  if (popup && popup.incognito === window.incognito && (popup.windowId === -1 || popup.windowId === windowId)) return window;
}
