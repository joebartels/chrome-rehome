import { expect, test, vi } from 'vitest';
import { createControlService } from '../../src/background/controls';
import { applySettingsEdit, parseSettingsEdit, type SettingsEdit } from '../../src/config/edits';
import { createConfigRepository } from '../../src/config/repository';
import type { Config } from '../../src/config/schema';
import { createOptionsController, type EditWriter } from '../../src/options/controller';
import { protectionFixture } from '../fixtures/protections';

const work = { id: 'work', enabled: true, pattern: 'https://example.com/*', group: 'Work' };
const news = { ...work, id: 'news', pattern: 'https://news.example.com/*', group: 'News' };
const settings: Config = { schemaVersion: 5, enabled: false, groupingEnabled: true, deduplicationEnabled: true,
  groupingRules: [work, news], duplicateRules: [] };
function harness() {
  let raw: unknown = settings;
  let read = async (): Promise<unknown> => raw;
  const writes = vi.fn<(edit: SettingsEdit) => void>();
  const listeners = new Set<() => void>();
  const write = async (value: Config) => { raw = value; };
  const repository = () => createConfigRepository({ read: () => read(), write, subscribe: listener => {
    listeners.add(listener); return () => { listeners.delete(listener); };
  } });
  const worker = createControlService({ ...protectionFixture(), config: repository(), workerId: 'test', runtime: () => 'ready' });
  const persist: EditWriter = async edit => {
    writes(edit);
    const result = await worker.handle({ kind: 'edit-settings', edit });
    return result.kind;
  };
  return {
    worker, writes, persist,
    open: (writer = persist) => createOptionsController(repository(), writer),
    get raw() { return raw as Config; },
    readWith: (next: typeof read) => { read = next; },
    external(value: unknown) { raw = value; for (const listener of listeners) listener(); },
    get listeners() { return listeners.size; },
  };
}
test('incomplete and invalid rows remain local; independent valid edits autosave without reactivating the master', async () => {
  const h = harness(); const editor = h.open(); await editor.ready;
  const id = editor.addRow('groupingRules');
  editor.editRow('groupingRules', id, row => { row.pattern = 'https://example.org/*'; });
  await editor.commitRow('groupingRules', id);
  expect(h.writes).not.toHaveBeenCalled();
  editor.editRow('groupingRules', 'news', row => { row.group = 'Reading'; });
  await editor.commitRow('groupingRules', 'news');
  expect(h.raw.groupingRules.map(row => row.group)).toEqual(['Work', 'Reading']);
  expect(h.raw.enabled).toBe(false);
  expect(editor.getState().draft?.groupingRules.at(-1)).toMatchObject({ id, group: '', pattern: 'https://example.org/*' });
  await editor.setFeature('deduplicationEnabled', false);
  expect(h.raw).toMatchObject({ deduplicationEnabled: false, groupingEnabled: true, enabled: false });
  editor.editRow('groupingRules', id, row => { row.group = 'Example'; });
  await editor.commitRow('groupingRules', id);
  expect(h.raw.groupingRules.at(-1)).toMatchObject({ id, group: 'Example', pattern: 'https://example.org/*' });
  editor.dispose();
});

test.each([false, true])('a whole-settings import checks the reviewed destination and preserves Processing=%s', async enabled => {
  const h = harness();
  const after = { ...settings, enabled:!enabled, groupingRules:[news], groupingEnabled:false };
  const edit = { kind:'replace', before:settings, after } as const;
  expect(parseSettingsEdit(edit)).toEqual(edit);
  for (const malformed of [undefined, null, {}, {...after, groupingRules:[{}]}, {schemaVersion:99}]) {
    expect(parseSettingsEdit({...edit, after:malformed})).toBeUndefined();
  }
  await h.worker.initialize();
  h.external({...settings, enabled, deduplicationEnabled:false});
  expect((await h.worker.handle({kind:'edit-settings', edit})).kind).toBe('conflict');
  expect(h.raw.groupingRules).toEqual(settings.groupingRules);
  const reviewed = { ...edit, before:h.raw };
  expect((await h.worker.handle({kind:'edit-settings', edit:reviewed})).kind).toBe('ok');
  expect(h.raw).toEqual({...after, enabled});
  expect((await h.worker.handle({kind:'edit-settings', edit:reviewed})).kind).toBe('ok');
});
test('stale editors merge different rows; incompatible edits to the same row stay local until explicitly discarded', async () => {
  const h = harness();
  const first = h.open(); const second = h.open(); await Promise.all([first.ready, second.ready]);
  first.editRow('groupingRules', 'work', row => { row.group = 'Projects'; });
  second.editRow('groupingRules', 'news', row => { row.group = 'Reading'; });
  await Promise.all([first.commitRow('groupingRules', 'work'), second.commitRow('groupingRules', 'news')]);
  expect(h.raw.groupingRules.map(row => row.group)).toEqual(['Projects', 'Reading']);
  first.editRow('groupingRules', 'work', row => { row.group = 'Work A'; });
  second.editRow('groupingRules', 'work', row => { row.group = 'Work B'; });
  await first.commitRow('groupingRules', 'work'); await second.commitRow('groupingRules', 'work');
  expect(second.getState()).toMatchObject({ conflict: true, conflictRow: { list: 'groupingRules', id: 'work' } });
  expect(second.getState().draft?.groupingRules[0]?.group).toBe('Work B');
  expect(h.raw.groupingRules[0]?.group).toBe('Work A');
  second.discardRow('groupingRules', 'work');
  expect(second.getState().draft?.groupingRules[0]?.group).toBe('Work A');
  first.dispose(); second.dispose();
});

test('a failed import requires fresh confirmation and cannot retry over a new draft', async () => {
  const h = harness();
  let fail = true;
  const editor = h.open(async edit => {
    if (fail) { fail = false; return 'unavailable'; }
    return h.persist(edit);
  });
  await editor.ready;
  const backup = { ...settings, groupingRules: [news] };
  await editor.replaceSettings(settings, backup);
  const draft = editor.addRow('groupingRules');
  await editor.retry();
  expect(h.raw).toEqual(settings);
  expect(editor.getState().canRetry).toBe(false);
  await editor.removeRow('groupingRules', draft);
  await editor.replaceSettings(settings, backup);
  expect(h.raw).toEqual(backup);
  editor.dispose();
});
test('delete and undo restore the affected rule at its saved priority and preserve independent edits', async () => {
  const h = harness(); const editor = h.open(); await editor.ready;
  await editor.removeRow('groupingRules', 'work');
  expect(h.raw.groupingRules.map(row => row.id)).toEqual(['news']);
  expect(editor.getState().canUndo).toBe(true);
  editor.editRow('groupingRules', 'news', row => { row.group = 'Updated'; });
  await editor.commitRow('groupingRules', 'news');
  await editor.undo();
  expect(h.raw.groupingRules).toEqual([work, { ...news, group: 'Updated' }]);
  expect(editor.getState().canUndo).toBe(false);
  await editor.moveRow('groupingRules', 'news', -1);
  expect(h.raw.groupingRules.map(row => row.id)).toEqual(['news', 'work']);
  editor.dispose();
});
test('deleting stale row contents conflicts; undo cannot reinsert before a vanished neighbor', async () => {
  const h = harness(); const editor = h.open(); await editor.ready;
  h.external({ ...settings, groupingRules: [{ ...work, group: 'Updated' }, news] });
  // The browser event is asynchronous; the currently displayed row still has its earlier contents.
  await editor.removeRow('groupingRules', 'work');
  expect(h.raw.groupingRules).toHaveLength(2);
  expect(editor.getState().conflict).toBe(true);
  await editor.removeRow('groupingRules', 'work');
  h.external({ ...settings, groupingRules: [] }); await editor.undo();
  expect(h.raw.groupingRules).toHaveLength(0);
  expect(editor.getState().conflict).toBe(true);
  editor.dispose();
});
test('a failed response after persistence is safely retryable without duplicating or reverting concurrent work', async () => {
  const h = harness(); let disconnected = true;
  const editor = h.open(async edit => {
    const result = await h.persist(edit);
    if (disconnected) { disconnected = false; throw Error('Disconnected after persistence'); }
    return result;
  });
  await editor.ready;
  const id = editor.addRow('groupingRules');
  editor.editRow('groupingRules', id, row => { row.group = 'Other'; row.pattern = 'https://other.example/*'; });
  await editor.commitRow('groupingRules', id);
  expect(editor.getState()).toMatchObject({ canRetry: true, busy: false });
  expect(h.raw.groupingRules.filter(row => row.id === id)).toHaveLength(1);
  h.external({ ...h.raw, enabled: true });
  await editor.retry();
  expect(editor.getState()).toMatchObject({ canRetry: false, message: 'Saved' });
  expect(h.raw.enabled).toBe(true);
  expect(h.raw.groupingRules.filter(row => row.id === id)).toHaveLength(1);
  editor.dispose();
});
test('verification observes authoritative storage, keeps a draft on a conflicting result, and keeps edits typed while saving', async () => {
  const h = harness(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const editor = h.open(async edit => { await gate; return h.persist(edit); }); await editor.ready;
  editor.editRow('groupingRules', 'news', row => { row.group = 'One'; });
  const saving = editor.commitRow('groupingRules', 'news');
  editor.editRow('groupingRules', 'news', row => { row.group = 'Two'; });
  const again = editor.commitRow('groupingRules', 'news');
  release(); await Promise.all([saving, again]);
  expect(h.raw.groupingRules[1]?.group).toBe('Two');
  expect(editor.getState().conflict).toBe(false);
  const stale = h.open(async () => 'ok'); await stale.ready;
  stale.editRow('groupingRules', 'news', row => { row.group = 'Not persisted'; });
  await stale.commitRow('groupingRules', 'news');
  expect(stale.getState()).toMatchObject({ conflict: true });
  expect(stale.getState().draft?.groupingRules[1]?.group).toBe('Not persisted');
  editor.dispose(); stale.dispose();
});
test('editing callbacks and derived drafts cannot mutate controller state; unavailable storage preserves text', async () => {
  const h = harness(); const editor = h.open(); await editor.ready;
  let mutateAgain!: () => void;
  editor.editRow('groupingRules', 'work', row => { row.group = 'Local'; mutateAgain = () => { row.group = 'Escaped'; }; });
  mutateAgain();
  editor.getState().draft!.groupingRules[0]!.group = 'Other';
  expect(editor.getState().draft?.groupingRules[0]?.group).toBe('Local');
  h.external({ schemaVersion: 99 }); await vi.waitFor(() => expect(editor.getState().saved?.kind).toBe('unavailable'));
  await editor.commitRow('groupingRules', 'work');
  expect(editor.getState().draft?.groupingRules[0]?.group).toBe('Local');
  expect(h.raw).toEqual({ schemaVersion: 99 });
  editor.dispose();
});
test('recoverable read failure permits retry, and disposal detaches and ignores outstanding work', async () => {
  const h = harness(); h.readWith(async () => { throw Error('offline'); });
  const editor = h.open(); await editor.ready;
  expect(editor.getState()).toMatchObject({ canRetry: true, saved: { kind: 'unavailable' } });
  h.readWith(async () => settings); await editor.retry();
  expect(editor.getState().saved?.kind).toBe('ready');
  const events = vi.fn(); editor.subscribe(events);
  const pending = editor.setFeature('groupingEnabled', false);
  editor.dispose(); const previousCount = events.mock.calls.length;
  await pending;
  expect(h.writes).not.toHaveBeenCalled();
  expect(events.mock.calls.length).toBe(previousCount);
  expect(h.listeners).toBe(1); // Only the worker repository remains.
});
test('malformed or stale adjacent reorder intents cannot retarget a different row', () => {
  expect(applySettingsEdit(settings, { kind: 'swap', list: 'groupingRules', first: 'missing', second: 'work' }).kind).toBe('conflict');
  const changed = applySettingsEdit(settings, { kind: 'swap', list: 'groupingRules', first: 'work', second: 'news' });
  expect(changed.kind).toBe('ok');
  if (changed.kind === 'ok') expect(changed.config.groupingRules.map(row => row.id)).toEqual(['news', 'work']);
});

test('blurring a field then deleting its row uses the just-committed value for undo', async () => {
  const h = harness(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const editor = h.open(async edit => { await gate; return h.persist(edit); }); await editor.ready;
  editor.editRow('groupingRules', 'work', row => { row.group = 'Revised'; });
  const blur = editor.commitRow('groupingRules', 'work');
  const remove = editor.removeRow('groupingRules', 'work');
  release(); await Promise.all([blur, remove]); await editor.undo();
  expect(h.raw.groupingRules[0]?.group).toBe('Revised');
  editor.dispose();
});

test('rapid feature changes and reorders operate on the state displayed to the user', async () => {
  const h = harness(); const third = { ...news, id: 'third', group: 'Third' };
  h.external({ ...settings, groupingRules: [work, news, third] });
  const editor = h.open(); await editor.ready;
  const off = editor.setFeature('groupingEnabled', false);
  expect(editor.getState().draft?.groupingEnabled).toBe(false);
  const on = editor.setFeature('groupingEnabled', true);
  const first = editor.moveRow('groupingRules', 'work', 1);
  expect(editor.getState().draft?.groupingRules.map(row => row.id)).toEqual(['news', 'work', 'third']);
  const next = editor.moveRow('groupingRules', 'work', 1);
  await Promise.all([off, on, first, next]);
  expect(h.raw.groupingEnabled).toBe(true);
  expect(h.raw.groupingRules.map(row => row.id)).toEqual(['news', 'third', 'work']);
  editor.dispose();
});
