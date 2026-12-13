import { historyKey, readActions, type RecentAction } from '../browser/action-history';
import { canUndoMove } from '../browser/action-recovery';

const visibleActionLimit = 5;

type Api = Pick<typeof chrome, 'storage' | 'tabs' | 'windows' | 'tabGroups' | 'webNavigation' | 'runtime'>;
export function mountRecentActions(api: Api, elements: { list: HTMLUListElement; status: HTMLElement; retry: HTMLButtonElement }) {
  const {list, status, retry} = elements;
  const doc = list.ownerDocument;
  let generation = 0;
  let disposed = false;
  let busy = false;
  let feedback = '';
  let watched = new Set<number>();
  let groups = new Set<number>();
  let sessionKey = '';
  let rendered: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (disposed || timer !== undefined) return;
    timer = setTimeout(() => { timer = undefined; void refresh(); }, 80);
  }
  function timestamp(time: number) {
    const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
    return minutes === 0 ? 'Just now' : minutes < 60 ? minutes + ' min ago' : new Date(time).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
  }
  const clock = setInterval(() => {
    for (const time of list.querySelectorAll('time')) time.textContent = timestamp(Date.parse(time.dateTime));
  }, 60000);
  async function refresh() {
    const read = ++generation;
    try {
      const window = await api.windows.getCurrent();
      if (window.type !== 'normal' || window.id === undefined) throw Error();
      const windowId = window.id;
      sessionKey = historyKey(window.incognito);
      const history = await readActions(api.storage.session, window.incognito);
      const rows = history.slice(0, visibleActionLimit);
      const available = await Promise.all(rows.map(row => row.state === 'available' &&
        (row.kind === 'closed' || canUndoMove(api, row, window.incognito))));
      if (disposed || read !== generation) return;
      const moves = rows.filter(row => row.kind === 'moved');
      watched = new Set(moves.map(row => row.tabId));
      groups = new Set(moves.flatMap(row => [row.from.groupId, row.to.groupId]));
      const signature = JSON.stringify([windowId, busy, rows.map((row,i) => [row.id, row.state, available[i]])]);
      if (rendered !== signature) {
        rendered = signature;
        const focused = doc.activeElement instanceof HTMLElement ? doc.activeElement.dataset.actionId : undefined;
        list.replaceChildren(...rows.map((row,index) => render(row, available[index] === true, windowId)));
        if (focused) {
          const next = [...list.querySelectorAll('button')].find(button => button.dataset.actionId === focused && !button.disabled);
          (next ?? doc.getElementById('recent-heading'))?.focus();
        }
      }
      status.textContent = feedback || (rows.length ? '' : 'No actions this session.');
      retry.hidden = true;
    } catch {
      if (disposed || read !== generation) return;
      rendered = undefined;
      list.replaceChildren();
      status.textContent = 'Could not load recent actions.';
      retry.hidden = false;
    }
  }
  function render(row: RecentAction, available: boolean, windowId: number) {
    const item = doc.createElement('li');
    const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    const path = doc.createElementNS(icon.namespaceURI!, 'path');
    path.setAttribute('d', row.kind === 'closed' ? 'M3 4h18v16H3z M3 9h18 M9 12l5 5m0-5-5 5' : 'M3 7V5h6l3 3h9v12H3V7z');
    icon.append(path);
    const label = doc.createElement('strong');
    const time = doc.createElement('time');
    const title = doc.createElement('span');
    const details = doc.createElement('span');
    const button = doc.createElement('button');
    const closed = row.kind === 'closed';
    label.textContent = closed ? 'Closed duplicate' : row.to.groupId >= 0 && row.from.groupId !== row.to.groupId ? 'Moved to group' : 'Moved tab';
    time.dateTime = new Date(row.time).toISOString();
    time.textContent = timestamp(row.time);
    time.title = new Date(row.time).toLocaleString();
    title.className = 'recent-title'; title.textContent = row.title;
    details.className = 'recent-details';
    details.textContent = closed ? row.site : row.from.groupId !== row.to.groupId ? row.from.group + ' → ' + row.to.group
      : row.from.windowId !== row.to.windowId ? 'Moved between windows' : 'Reordered in ' + row.from.group;
    button.dataset.actionId = row.id;
    button.textContent = row.state === 'done' ? closed ? 'Reopened' : 'Move undone'
      : row.state === 'attempted' ? 'Recovery unconfirmed' : !available ? 'Undo unavailable' : closed ? 'Reopen tab' : 'Undo move';
    button.disabled = !available || busy;
    button.addEventListener('click', async () => {
      if (busy || !available) return;
      busy = true; rendered = undefined; button.disabled = true;
      try {
        const ok = await api.runtime.sendMessage({ kind: 'recover-action', id: row.id, windowId });
        feedback = ok === true ? '' : 'Recovery could not be verified. Check your tabs.';
      } catch { feedback = 'Recovery could not be verified. Check your tabs.'; }
      finally { busy = false; if (!disposed) void refresh(); }
    });
    const heading = doc.createElement('div');
    heading.className = 'recent-action-heading';
    heading.append(label, time);
    item.append(icon, heading, title, details, button);
    return item;
  }
  const stored = (changes: Record<string, unknown>, area: string) => { if (area === 'session' && Object.hasOwn(changes, sessionKey)) schedule(); };
  const tab = (id: number) => { if (watched.has(id)) schedule(); };
  const group = (g: chrome.tabGroups.TabGroup) => { if (groups.has(g.id)) schedule(); };
  api.storage.onChanged.addListener(stored);
  api.tabs.onUpdated.addListener(tab); api.tabs.onMoved.addListener(tab); api.tabs.onRemoved.addListener(tab); api.tabs.onAttached.addListener(tab);
  api.tabGroups.onRemoved.addListener(group); api.tabGroups.onUpdated.addListener(group);
  retry.addEventListener('click', refresh);
  void refresh();
  return { dispose() {
    disposed = true; clearInterval(clock); clearTimeout(timer);
    api.storage.onChanged.removeListener(stored);
    api.tabs.onUpdated.removeListener(tab); api.tabs.onMoved.removeListener(tab); api.tabs.onRemoved.removeListener(tab); api.tabs.onAttached.removeListener(tab);
    api.tabGroups.onRemoved.removeListener(group); api.tabGroups.onUpdated.removeListener(group);
    retry.removeEventListener('click', refresh);
  }};
}
