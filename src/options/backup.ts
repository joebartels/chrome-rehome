import { parseConfig, type Config } from '../config/schema';
import { sameSettings } from '../config/edits';
import type { createOptionsController, EditorState } from './controller';

function downloadConfig(config: Config): void {
  const file = new Blob([JSON.stringify(config, null, 2), '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'chromerehome-config.json';
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
}

async function readBackup(file: File): Promise<Config> {
  // Allow pretty-printed exports of a full local storage area while bounding the read.
  if (file.size > 32 * 1024 * 1024) throw new Error('Choose a JSON backup of 32 MiB or less.');
  const text = await file.text();
  let raw: unknown;
  try { raw = JSON.parse(text); }
  catch { throw new Error('The selected file does not contain valid JSON.'); }
  const parsed = parseConfig(raw);
  if (parsed.kind !== 'ready') throw new Error(parsed.message);
  return parsed.config;
}

function ruleCount(count: number, singular: string, plural: string): string {
  return count + ' ' + (count === 1 ? singular : plural);
}

export function mountBackup(root: HTMLElement, controller: ReturnType<typeof createOptionsController>) {
  const exportButton = root.querySelector<HTMLButtonElement>('#export-json')!;
  const importButton = root.querySelector<HTMLButtonElement>('#import-json')!;
  const input = root.querySelector<HTMLInputElement>('#backup-file')!;
  const message = root.querySelector<HTMLElement>('#backup-message')!;
  const confirm = root.querySelector<HTMLElement>('#backup-confirm')!;
  const replace = root.querySelector<HTMLButtonElement>('#replace-settings')!;
  const cancel = root.querySelector<HTMLButtonElement>('#cancel-import')!;
  let selection = 0;
  let review: { before: Config; after: Config } | undefined;

  function reset() {
    ++selection;
    review = undefined;
    confirm.hidden = true;
    input.value = '';
    message.textContent = '';
  }
  function render(state: EditorState) {
    importButton.disabled = state.saved?.kind !== 'ready';
    exportButton.disabled = state.saved?.kind !== 'ready';
    replace.disabled = state.busy || state.hasLocalEdits || importButton.disabled;
    if (!review) return;
    const { after, before } = review;
    if (state.saved?.kind !== 'ready' || !sameSettings(state.saved.config, before)) {
      reset();
      message.textContent = 'Settings changed. Choose the backup again to review the replacement.';
      return;
    }
    const counts = ruleCount(after.groupingRules.length, 'grouping rule', 'grouping rules') + ' and ' +
      ruleCount(after.duplicateRules.length, 'duplicate policy', 'duplicate policies');
    message.textContent = 'Replace this profile’s saved rules and feature settings with ' + counts +
      ' from the backup? Processing stays ' + (before.enabled ? 'on.' : 'paused.') +
      (state.hasLocalEdits ? ' Finish or discard unsaved rule edits first.' : '');
  }
  exportButton.addEventListener('click', async () => {
    reset();
    const request = selection;
    const config = await controller.readSavedSettings();
    if (selection !== request) return;
    if (config) downloadConfig(config);
    else message.textContent = 'Couldn’t read saved settings for export.';
  });
  importButton.addEventListener('click', () => { reset(); input.click(); });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    reset();
    if (!file) return;
    const request = selection;
    const saved = controller.getState().saved;
    if (saved?.kind !== 'ready') return;
    try {
      const after = await readBackup(file);
      if (request !== selection) return;
      review = { before: saved.config, after };
      confirm.hidden = false;
      render(controller.getState());
      if (review) cancel.focus();
    } catch (error) {
      if (request === selection) message.textContent = error instanceof Error ? error.message : 'Couldn’t read this backup.';
    }
  });
  cancel.addEventListener('click', () => { reset(); importButton.focus(); });
  replace.addEventListener('click', async () => {
    if (!review || replace.disabled) return;
    const { before, after } = review;
    reset();
    const request = selection;
    importButton.focus();
    await controller.replaceSettings(before, after);
    if (request === selection) message.textContent = controller.getState().message;
  });
  return render;
}
