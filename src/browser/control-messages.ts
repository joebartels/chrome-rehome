import type { ControlReply } from '../controls/protocol';

type Runtime = Pick<typeof chrome.runtime, 'id' | 'getURL' | 'onMessage'>;
export function registerControlMessages(runtime: Runtime, service: { handle(raw: unknown, settingsContext?: { incognito: boolean }): Promise<ControlReply> },
  recover?: (id: string, windowId: number, sender: chrome.runtime.MessageSender) => Promise<boolean>): () => void {
  const allowed = new Set(['options/index.html', 'popup/index.html'].map(path => runtime.getURL(path)));
  const listener = (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (reply: ControlReply | boolean) => void) => {
    if (sender.id !== runtime.id || !sender.url || !allowed.has(sender.url)) return false;
    const isSettings = sender.url === runtime.getURL('options/index.html');
    if (message && typeof message === 'object' && 'kind' in message && message.kind === 'recover-action') {
      // A toolbar sender may have no tab frame. Nested frames cannot recover actions.
      if ((sender.frameId !== undefined && sender.frameId !== 0 && (sender.frameId !== -1 || sender.tab)) ||
        isSettings || !recover || !('id' in message) || typeof message.id !== 'string' || message.id.length > 64 ||
        !('windowId' in message) || typeof message.windowId !== 'number' || !Number.isSafeInteger(message.windowId) || message.windowId < 0) return false;
      void recover(message.id, message.windowId, sender).then(sendResponse, () => sendResponse(false));
      return true;
    }
    if (sender.frameId !== undefined && sender.frameId !== 0) return false;
    const context = isSettings && typeof sender.tab?.incognito === 'boolean' ? { incognito: sender.tab.incognito } : undefined;
    if (isSettings && !context && message && typeof message === 'object' && 'feature' in message && 'kind' in message && message.kind === 'set-tab-protected') return false;
    void service.handle(message, context).then(sendResponse);
    // Promise-only onMessage listeners are not supported by Chrome 120.
    return true;
  };
  runtime.onMessage.addListener(listener);
  return () => { runtime.onMessage.removeListener(listener); };
}
