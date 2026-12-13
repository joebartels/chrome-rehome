import type { createConfigRepository } from '../config/repository';
import type { ConfigState } from '../config/schema';
import type { createSettingsExceptions } from '../browser/settings-exceptions';
import { createOptionsController, type EditorState, type EditWriter, type RuleList } from './controller';
import { mountExceptions } from './exceptions-view';
import { previewDraft, type DuplicatePreview } from './model';
import { createRuleRow } from './rows';
import { mountBackup } from './backup';

type Controller = ReturnType<typeof createOptionsController>;
type Elements = { heading: Pick<HTMLElement, 'textContent'>; message: Pick<HTMLElement, 'textContent' | 'dataset'>; editor?: HTMLElement };

export function createOptionsView(state: ConfigState) {
  const heading = 'ChromeReHome / Settings';
  if (state.kind === 'ready') {
    const { enabled, groupingEnabled, deduplicationEnabled } = state.config;
    let message: string;
    if (!enabled) message = 'Auto-grouping and tab de-duplication are paused. Turn on Processing in the toolbar popup to resume.';
    else if (!groupingEnabled && !deduplicationEnabled) message = 'Both features are off.';
    else {
      message = groupingEnabled && deduplicationEnabled ? 'Auto-grouping and tab de-duplication are on.'
        : groupingEnabled ? 'Auto-grouping is on. Tab de-duplication is off.' : 'Auto-grouping is off. Tab de-duplication is on.';
      if (deduplicationEnabled) message += ' Older duplicate tabs may close after verified placement.';
      message += ' Interrupted operations may pause processing until Chrome restarts.';
    }
    return { heading, message, severity: 'info' };
  }
  const actions = {
    invalid: 'Stored configuration is invalid. Restore valid configuration using your configuration backup.',
    'future-version': 'Stored configuration requires a newer extension version. Update the extension to read it.',
    storage: 'Configuration storage is unavailable. Reload this page to try again.',
  };
  return { heading, message: `${actions[state.reason]} Automatic processing is unavailable.`, severity: 'error' };
}

export function mountOptions(elements: Elements, config: ReturnType<typeof createConfigRepository>, writeEdit?: EditWriter,
  exceptions?: ReturnType<typeof createSettingsExceptions>) {
  const controller = createOptionsController(config, writeEdit);
  const editor = elements.editor && createEditorView(elements.editor, controller);
  const disposeExceptions = elements.editor && exceptions && mountExceptions(elements.editor, exceptions);
  function render(state: EditorState) {
    if (!state.saved) return;
    const view = createOptionsView(state.saved);
    elements.heading.textContent = view.heading;
    elements.message.textContent = view.message;
    elements.message.dataset.severity = view.severity;
    editor?.render(state);
  }
  const detach = controller.subscribe(render);
  render(controller.getState());
  return { ready: controller.ready, dispose() { detach(); editor?.dispose(); disposeExceptions?.(); controller.dispose(); } };
}

function mountList(root: HTMLElement, list: RuleList, controller: Controller) {
  const container = root.querySelector<HTMLElement>(`#${list} .rules`)!;
  const add = root.querySelector<HTMLButtonElement>(`#add-${list}`)!;
  const feature = list === 'groupingRules' ? 'groupingEnabled' : 'deduplicationEnabled';
  const toggle = root.querySelector<HTMLInputElement>(`#${feature}`)!;
  const rows = new Map<string, ReturnType<typeof createRuleRow>>();
  add.addEventListener('click', () => { rows.get(controller.addRow(list))?.focus(); });
  toggle.addEventListener('change', () => { void controller.setFeature(feature, toggle.checked); });
  function rowFor(id: string) {
    return createRuleRow(list, id, controller, async action => {
      const before = controller.getState().draft?.[list];
      const index = before?.findIndex(row => row.id === id) ?? -1;
      if (action === 'delete') {
        await controller.removeRow(list, id);
        const current = controller.getState().draft?.[list] ?? [];
        const next = current[Math.min(index, current.length - 1)];
        if (next) rows.get(next.id)?.focus(); else add.focus();
      } else {
        await controller.moveRow(list, id, action === 'up' ? -1 : 1);
        rows.get(id)?.focus(action);
      }
    });
  }
  return (state: EditorState) => {
    const rules = state.draft?.[list] ?? [];
    toggle.checked = state.draft?.[feature] === true;
    toggle.disabled = state.saved?.kind !== 'ready';
    add.disabled = rules.length >= 100 || state.saved?.kind !== 'ready';
    const valid = new Set(rules.map(item => item.id));
    for (const [id, row] of rows) if (!valid.has(id)) { row.node.remove(); rows.delete(id); }
    rules.forEach((rule, index) => {
      let row = rows.get(rule.id);
      if (!row) { row = rowFor(rule.id); rows.set(rule.id, row); }
      if (container.children[index] !== row.node) container.insertBefore(row.node, container.children[index] ?? null);
      const errors = state.validation?.kind === 'invalid'
        ? state.validation.errors.filter(e => e.list === list && e.ruleIndex === index) : [];
      row.update(rule, index, rules.length, errors, state.conflictRow?.list === list && state.conflictRow.id === rule.id);
    });
  };
}

function mountPreview(root: HTMLElement, controller: Controller) {
  const preview = root.querySelector<HTMLDetailsElement>('.preview')!;
  const url = root.querySelector<HTMLInputElement>('#preview-url')!;
  const compare = root.querySelector<HTMLInputElement>('#preview-compare-url')!;
  const result = (id: string) => root.querySelector<HTMLElement>(`#preview-${id}`)!;
  const grouping = result('grouping'), left = result('duplicate-left'), right = result('duplicate-right'), comparison = result('comparison');
  const explanation = result('explanation');
  function describe(value: DuplicatePreview): string {
    switch (value.kind) {
      case 'allowed': return `Policy ${value.ruleIndex + 1} allows duplicates: ${value.match}`;
      case 'policy': return `Duplicate rule ${value.ruleIndex + 1}: ${value.match}`;
      case 'conservative': return 'Conservative duplicate comparison';
      case 'empty': return '';
      case 'invalid': return 'Invalid or unsupported duplicate URL';
      case 'disabled': return 'Tab de-duplication is off';
    }
  }
  function render(state: EditorState) {
    if (!state.draft || !preview.open) return;
    const value = previewDraft(state.draft, url.value, compare.value);
    explanation.textContent = value.kind === 'ready' ? value.comparison.explanation ?? '' : '';
    if (value.kind === 'invalid') {
      grouping.textContent = 'Fix rule errors to preview.'; left.textContent = ''; right.textContent = ''; comparison.textContent = ''; return;
    }
    const group = value.grouping;
    grouping.textContent = group.kind === 'matched' ? `Grouping rule ${group.ruleIndex + 1}: ${group.group}`
      : group.kind === 'empty' ? 'Enter a URL to preview grouping'
      : group.kind === 'disabled' ? 'Auto-grouping is off'
      : group.kind === 'invalid' ? 'Invalid or unsupported URL' : 'No grouping rule matches';
    left.textContent = describe(value.duplicate.left); right.textContent = describe(value.duplicate.right);
    comparison.textContent = { equivalent: 'Equivalent duplicate URLs', distinct: 'Distinct URLs', invalid: 'Invalid or unsupported comparison URL',
      incomplete: '', disabled: '', allowed: 'Allow duplicates applies. Both tabs can stay open.' }[value.comparison.kind];
  }
  const refresh = () => render(controller.getState());
  preview.addEventListener('toggle', refresh); url.addEventListener('input', refresh); compare.addEventListener('input', refresh);
  return render;
}

function createEditorView(root: HTMLElement, controller: Controller) {
  const renderGrouping = mountList(root, 'groupingRules', controller);
  const renderDuplicates = mountList(root, 'duplicateRules', controller);
  const renderPreview = mountPreview(root, controller);
  const renderBackup = mountBackup(root, controller);
  const message = document.querySelector<HTMLElement>('#editor-message')!;
  const retry = document.querySelector<HTMLButtonElement>('#retry')!;
  const undo = document.querySelector<HTMLButtonElement>('#undo')!;
  retry.addEventListener('click', () => { void controller.retry(); });
  undo.addEventListener('click', () => { void controller.undo(); });
  let previousMessage = '';
  let messageTimer: ReturnType<typeof setTimeout> | undefined;
  function render(state: EditorState) {
    root.hidden = !state.draft || state.saved?.kind !== 'ready';
    const nextMessage = state.busy ? 'Saving…' : state.message;
    if (nextMessage !== previousMessage) {
      clearTimeout(messageTimer);
      message.textContent = previousMessage = nextMessage;
      if (nextMessage === 'Saved') messageTimer = setTimeout(() => { message.textContent = ''; }, 3000);
    }
    message.dataset.severity = state.canRetry || state.conflict ? 'error' : 'info';
    retry.hidden = !state.canRetry; undo.hidden = !state.canUndo;
    retry.disabled = undo.disabled = state.busy;
    renderGrouping(state); renderDuplicates(state); renderPreview(state); renderBackup(state);
  }
  return { render, dispose() { clearTimeout(messageTimer); } };
}
