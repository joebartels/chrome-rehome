import type { createConfigRepository } from '../config/repository';
import type { Config, ConfigState } from '../config/schema';
import { applySettingsEdit, sameRule, type Feature, type RuleList, type SavedRule, type SettingsEdit } from '../config/edits';
import { createDraft, validateDraft, type DraftValidation, type EditorDraft } from './model';

export type { RuleList };
export type EditWriter = (edit: SettingsEdit) => Promise<'ok' | 'invalid' | 'conflict' | 'unavailable'>;
type Row<L extends RuleList = RuleList> = EditorDraft[L][number];
// Edits queued for the same row share the baseline advanced by each verified local write.
type LocalRow = { list: RuleList; base: { rule: SavedRule | undefined }; row: Row };
type RowKey = { list: RuleList; id: string };

export type EditorState = Readonly<{
  saved?: ConfigState;
  draft?: EditorDraft;
  validation?: DraftValidation;
  busy: boolean;
  hasLocalEdits: boolean;
  conflict: boolean;
  conflictRow?: RowKey;
  message: string;
  canRetry: boolean;
  canUndo: boolean;
}>;

export function createOptionsController(repository: ReturnType<typeof createConfigRepository>, writeEdit?: EditWriter) {
  const listeners = new Set<(state: EditorState) => void>();
  const changes = new Map<string, LocalRow>();
  const pendingControls = new Set<Extract<SettingsEdit, { kind: 'feature' | 'swap' }>>();
  const key = (list: RuleList, id: string) => list + ':' + id;
  let saved: ConfigState | undefined;
  let lastGood: Config | undefined;
  let queue = Promise.resolve();
  let pending = 0;
  let disposed = false;
  let message = '';
  let retryAction: (() => Promise<void>) | undefined;
  let undoAction: SettingsEdit | undefined;
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  let conflictRow: RowKey | undefined;

  function getState(): EditorState {
    const draft = lastGood && createDraft(lastGood);
    if (draft) for (const change of changes.values()) {
      const rows: Row[] = draft[change.list];
      const index = rows.findIndex(row => row.id === change.row.id);
      const copy = { ...change.row };
      if (index < 0) rows.push(copy); else rows[index] = copy;
    }
    if (draft) for (const edit of pendingControls) {
      if (edit.kind === 'feature') draft[edit.feature] = edit.after;
      else {
        const rows: Row[] = draft[edit.list];
        const first = rows.findIndex(row => row.id === edit.first);
        if (first >= 0 && rows[first + 1]?.id === edit.second) [rows[first], rows[first + 1]] = [rows[first + 1]!, rows[first]!];
      }
    }
    return { ...(saved ? { saved } : {}), ...(draft ? { draft, validation: validateDraft(draft) } : {}),
      busy: pending > 0, hasLocalEdits: changes.size > 0, conflict: !!conflictRow, ...(conflictRow ? { conflictRow: { ...conflictRow } } : {}),
      message, canRetry: !!retryAction, canUndo: !!undoAction };
  }
  function emit(): void {
    if (disposed) return;
    const state = getState();
    for (const listener of listeners) listener(state);
  }
  function observe(state: ConfigState): void {
    if (disposed) return;
    saved = state;
    if (state.kind === 'ready') lastGood = state.config;
    else if (!pending && state.reason === 'storage') {
      message = state.message;
      retryAction = async () => {
        retryAction = undefined;
        await repository.load();
        if (repository.getCurrent()?.state.kind === 'ready') message = '';
        emit();
      };
    }
    emit();
  }
  const detach = repository.subscribe(observe);
  const ready = repository.load().then(() => {});

  function schedule(action: () => Promise<void>): Promise<void> {
    if (disposed) return Promise.resolve();
    pending++;
    emit();
    const run = queue.then(async () => { if (!disposed) await action(); });
    queue = run.catch(() => {});
    return run.finally(() => { pending--; emit(); });
  }
  function clearUndo(): void {
    clearTimeout(undoTimer);
    undoAction = undefined;
  }
  function offerUndo(edit: SettingsEdit): void {
    clearUndo();
    undoAction = edit;
    undoTimer = setTimeout(() => { clearUndo(); emit(); }, 8000);
  }

  async function persist(edit: SettingsEdit, onSaved?: () => void): Promise<void> {
    const retry = () => schedule(() => persist(edit, onSaved));
    const keyRow = edit.kind === 'update' ? { list: edit.list, id: edit.before.id }
      : edit.kind === 'delete' || edit.kind === 'insert' ? { list: edit.list, id: edit.rule.id } : undefined;
    let result: Awaited<ReturnType<EditWriter>> = 'unavailable';
    try {
      if (writeEdit) result = await writeEdit(edit);
    } catch { /* A disconnected response can follow a completed write. The same intent is safe to retry. */ }
    if (disposed) return;
    await repository.load();
    if (disposed) return;
    retryAction = undefined;
    const verified = repository.getCurrent()?.state;
    if (result === 'ok' && verified?.kind === 'ready') {
      const check = applySettingsEdit(verified.config, edit);
      if (check.kind !== 'ok' || check.config !== verified.config) result = 'conflict';
    }
    if (result === 'conflict') {
      conflictRow = keyRow;
      message = 'Settings changed elsewhere. Review the latest value before editing again.';
    } else if (result === 'invalid') {
      message = 'This edit conflicts with another rule or a settings limit. Check the rule and try again.';
    } else if (result !== 'ok' || repository.getCurrent()?.state.kind !== 'ready') {
      if (edit.kind === 'replace') {
        message = 'Couldn’t verify the import. Check the saved settings, then choose the backup again if needed.';
      } else {
        message = 'Couldn’t save or verify this change.';
        retryAction = retry;
      }
    } else {
      conflictRow = undefined;
      message = 'Saved';
      onSaved?.();
    }
    emit();
  }

  function editRow<L extends RuleList>(list: L, id: string, update: (row: Row<L>) => void): void {
    if (disposed || !lastGood) return;
    const itemKey = key(list, id);
    const local = changes.get(itemKey);
    const original = local?.row ?? createDraft(lastGood)[list].find(row => row.id === id);
    if (!original) return;
    const next = { ...original } as Row<L>;
    update(next);
    const base = local?.base ?? { rule: lastGood[list].find(row => row.id === id) };
    changes.set(itemKey, { list, base, row: { ...next, id } });
    retryAction = undefined;
    message = '';
    emit();
  }
  function addRow(list: RuleList): string {
    const id = crypto.randomUUID();
    if (!lastGood || disposed) return id;
    const row: Row = list === 'groupingRules' ? { id, enabled: true, pattern: '', group: '' } : {
      id, enabled: true, scope: 'host', action: 'deduplicate', match: '', ignoredQueryNames: '',
      ignoreFragment: false, ignoreTrailingSlash: false, sortQueryParameters: false,
    };
    changes.set(key(list, id), { list, base: { rule: undefined }, row });
    emit();
    return id;
  }

  function commitRow(list: RuleList, id: string): Promise<void> {
    const itemKey = key(list, id);
    const local = changes.get(itemKey);
    if (!local || !lastGood) return Promise.resolve();
    return schedule(async () => {
      if (!lastGood || !changes.has(itemKey)) return;
      // Validate this row against the saved document; an unrelated incomplete row stays private.
      const scoped = createDraft(lastGood);
      const rows: Row[] = scoped[list];
      const index = rows.findIndex(row => row.id === id);
      if (index < 0) rows.push(local.row); else rows[index] = local.row;
      const validation = validateDraft(scoped);
      if (validation.kind !== 'ready') {
        message = validation.errors.find(error => !error.field)?.message ?? '';
        retryAction = undefined;
        return;
      }
      const after = validation.config[list].find(row => row.id === id)!;
      const onSaved = () => {
        local.base.rule = after;
        if (changes.get(itemKey) === local) changes.delete(itemKey);
      };
      if (sameRule(local.base.rule, after) && sameRule(lastGood[list].find(row => row.id === id), after)) {
        onSaved();
        return;
      }
      await persist(local.base.rule ? { kind: 'update', list, before: local.base.rule, after }
        : { kind: 'insert', list, rule: after, beforeId: null }, onSaved);
    });
  }
  function discardRow(list: RuleList, id: string): void {
    changes.delete(key(list, id));
    if (conflictRow?.list === list && conflictRow.id === id) conflictRow = undefined;
    retryAction = undefined;
    message = '';
    emit();
  }
  function removeRow(list: RuleList, id: string): Promise<void> {
    const local = changes.get(key(list, id));
    const base = local?.base ?? { rule: lastGood?.[list].find(row => row.id === id) };
    const rows = lastGood?.[list] ?? [];
    const position = rows.findIndex(row => row.id === id);
    const beforeId = position >= 0 ? rows[position + 1]?.id ?? null : null;
    return schedule(async () => {
      if (!base.rule) { discardRow(list, id); return; }
      const rule = base.rule;
      await persist({ kind: 'delete', list, rule }, () => {
        changes.delete(key(list, id));
        offerUndo({ kind: 'insert', list, rule, beforeId });
      });
    });
  }
  // Show the intended switch value or row order while the writer confirms it. A
  // second click acts on the same arrangement the user can see.
  function commitControl(edit: Extract<SettingsEdit, { kind: 'feature' | 'swap' }>): Promise<void> {
    pendingControls.add(edit);
    return schedule(async () => {
      try { await persist(edit); }
      finally { pendingControls.delete(edit); }
    });
  }
  function moveRow(list: RuleList, id: string, direction: -1 | 1): Promise<void> {
    const rows = getState().draft?.[list];
    const index = rows?.findIndex(row => row.id === id) ?? -1;
    const neighbor = rows?.[index + direction];
    if (index < 0 || !neighbor) return Promise.resolve();
    const first = direction === -1 ? neighbor.id : id;
    const second = direction === -1 ? id : neighbor.id;
    return commitControl({ kind: 'swap', list, first, second });
  }
  function setFeature(feature: Feature, after: boolean): Promise<void> {
    const draft = getState().draft;
    if (!draft) return Promise.resolve();
    return commitControl({ kind: 'feature', feature, before: draft[feature], after });
  }
  async function readSavedSettings(): Promise<Config | undefined> {
    // Leaving a text field can queue an autosave just before the export click.
    await queue;
    if (disposed) return;
    const state = await repository.load();
    return state.kind === 'ready' ? state.config : undefined;
  }
  function replaceSettings(before: Config, after: Config): Promise<void> {
    if (disposed || pending || changes.size || saved?.kind !== 'ready') return Promise.resolve();
    clearUndo();
    return schedule(() => persist({ kind: 'replace', before, after }, () => { message = 'Settings imported.'; }));
  }
  return {
    ready, getState, addRow, editRow, commitRow, discardRow, removeRow, moveRow, setFeature, readSavedSettings, replaceSettings,
    retry: () => retryAction?.() ?? Promise.resolve(),
    undo(): Promise<void> {
      const edit = undoAction;
      clearUndo();
      return edit ? schedule(() => persist(edit)) : Promise.resolve();
    },
    subscribe(listener: (state: EditorState) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { disposed = true; detach(); clearUndo(); changes.clear(); pendingControls.clear(); listeners.clear(); repository.dispose(); },
  };
}
