import type { ControlReply } from '../controls/protocol';

type Runtime = Pick<typeof chrome.runtime, 'id' | 'getURL' | 'onMessage'>;
export function registerControlMessages(runtime: Runtime, service: { handle(raw: unknown, settingsContext?: { incognito: boolean }): Promise<ControlReply> }): () => void {
  const allowed = new Set(['options/index.html', 'popup/index.html'].map(path => runtime.getURL(path)));
  const listener = (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (reply: ControlReply) => void) => {
    if (sender.id !== runtime.id || !sender.url || !allowed.has(sender.url) || sender.frameId !== undefined && sender.frameId !== 0) return false;
    const isSettings = sender.url === runtime.getURL('options/index.html');
    const context = isSettings && typeof sender.tab?.incognito === 'boolean' ? { incognito: sender.tab.incognito } : undefined;
    if (isSettings && !context && message && typeof message === 'object' && 'feature' in message && 'kind' in message && message.kind === 'set-tab-protected') return false;
    void service.handle(message, context).then(sendResponse);
    // Promise-only onMessage listeners are not supported by Chrome 120.
    return true;
  };
  runtime.onMessage.addListener(listener);
  return () => { runtime.onMessage.removeListener(listener); };
}
