import type { createSettingsExceptions, SettingsException } from '../browser/settings-exceptions';
import { decorateDeleteButton } from './rows';

type Source = ReturnType<typeof createSettingsExceptions>;
type Feature = 'skipGrouping' | 'allowDuplicates';

export function mountExceptions(root: HTMLElement, source: Source) {
  const status = document.createElement('div');
  status.className = 'feedback';
  status.setAttribute('aria-live', 'polite');
  const message = document.createElement('span');
  const undo = document.createElement('button');
  undo.textContent = 'Undo'; undo.hidden = true;
  const retry = document.createElement('button');
  retry.textContent = 'Retry'; retry.hidden = true;
  status.append(message, undo, retry); root.prepend(status);
  let generation = 0;
  let disposed = false;
  let pending = false;
  let loadFailed = false;
  const rendered = new Map<string, { item: SettingsException; node: HTMLElement }>();
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  let restore: (() => Promise<void>) | undefined;
  let retryAction: (() => Promise<void>) | undefined;
  function setPending(value: boolean) {
    pending = value;
    for (const { node } of rendered.values()) node.querySelector('button')!.disabled = value;
  }
  function clearUndo() {
    clearTimeout(undoTimer); undo.hidden = true; restore = undefined;
  }
  undo.addEventListener('click', () => { void restore?.(); });
  retry.addEventListener('click', () => { void retryAction?.(); });
  async function change(row: SettingsException, feature: Feature, enabled: boolean) {
    if (pending) return;
    setPending(true); clearUndo(); retry.hidden = true; retryAction = undefined;
    try {
      await source.set(row, feature, enabled);
      if (disposed) return;
      message.textContent = enabled ? 'Tab exception restored.' : 'Tab exception removed.';
      if (!enabled) {
        restore = () => change(row, feature, true); undo.hidden = false;
        undoTimer = setTimeout(clearUndo, 8000);
      }
    } catch {
      if (disposed) return;
      message.textContent = 'Couldn’t verify this tab exception. The tab may have changed.';
      retry.hidden = false; retryAction = () => change(row, feature, enabled);
    } finally { setPending(false); }
    await refresh();
  }
  function renderRow(item: SettingsException, feature: Feature) {
    const row = document.createElement('div'); row.className = 'exception rule-line';
    const name = document.createElement('div'); name.className = 'exception-name';
    const icon = document.createElement('span'); icon.className = 'tab-icon'; icon.setAttribute('aria-hidden', 'true');
    const target = document.createElement('div');
    const title = document.createElement('strong'); title.textContent = item.title || 'Untitled tab';
    const lifetime = document.createElement('small'); lifetime.textContent = 'Open tab · This session';
    target.append(title, lifetime); name.append(icon, target);
    const action = document.createElement('span'); action.className = 'action';
    action.textContent = feature === 'skipGrouping' ? 'Skip auto-grouping' : 'Allow duplicates';
    const trash = document.createElement('button'); trash.type = 'button'; trash.disabled = pending;
    decorateDeleteButton(trash, `Remove ${feature === 'skipGrouping' ? 'auto-grouping' : 'de-duplication'} exception for ${title.textContent}`);
    trash.addEventListener('click', () => { void change(item, feature, false); });
    row.append(name, action, trash); return row;
  }
  async function refresh() {
    const request = ++generation;
    try {
      const items = await source.list();
      if (disposed || request !== generation) return;
      if (loadFailed) {
        loadFailed = false; message.textContent = ''; retry.hidden = true; retryAction = undefined;
      }
      const present = new Set<string>();
      for (const [id, feature] of [['groupingRules', 'skipGrouping'], ['duplicateRules', 'allowDuplicates']] as const) {
        const container = root.querySelector<HTMLElement>(`#${id} .exceptions`)!;
        items.filter(item => item[feature]).forEach((item, index) => {
          const key = `${feature}-${item.receipt.tabId}`;
          present.add(key);
          let row = rendered.get(key);
          if (!row || row.item.title !== item.title || row.item.receipt.windowId !== item.receipt.windowId
            || row.item.receipt.documentId !== item.receipt.documentId) {
            row?.node.remove();
            row = { item, node: renderRow(item, feature) };
            rendered.set(key, row);
          }
          if (container.children[index] !== row.node) container.insertBefore(row.node, container.children[index] ?? null);
        });
      }
      for (const [key, row] of rendered) if (!present.has(key)) { row.node.remove(); rendered.delete(key); }
    } catch {
      if (disposed || request !== generation) return;
      loadFailed = true;
      for (const row of rendered.values()) row.node.remove();
      rendered.clear();
      message.textContent = 'Couldn’t load open-tab exceptions.'; retry.hidden = false;
      retryAction = async () => { retry.hidden = true; message.textContent = ''; await refresh(); };
    }
  }
  const unsubscribe = source.subscribe(() => { void refresh(); });
  void refresh();
  return () => { disposed = true; clearUndo(); unsubscribe(); };
}
