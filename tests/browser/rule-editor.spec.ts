import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import validV3 from '../fixtures/config/valid-v3.json' with { type: 'json' };
import type { Config } from '../../src/config/schema';

type Editor = { context: BrowserContext; page: Page; url: string; errors: string[] };
async function isolatedEditor({}, use: (editor: Editor) => Promise<void>) {
  const extension = resolve('dist');
  await access(join(extension, 'manifest.json'));
  const profile = await mkdtemp(join(tmpdir(), 'chromerehome-editor-'));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const errors: string[] = [];
    context.on('page', (page) =>
      page.on('pageerror', (error) => {
        errors.push(error.message);
      }),
    );
    const page = await context.newPage();
    const url = `chrome-extension://${new URL(worker.url()).host}/options/index.html`;
    await page.goto(url);
    await expect(page.getByRole('status')).toContainText('are paused');
    await context.route('https://editor.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Editor fixture</title>' }),
    );
    await use({ context, page, url, errors });
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}
const test = base.extend<{ editor: Editor; destination: Editor }>({ editor: isolatedEditor, destination: isolatedEditor });
const empty = {
  schemaVersion: 5,
  enabled: false,
  groupingEnabled: true,
  deduplicationEnabled: true,
  groupingRules: [],
  duplicateRules: [],
};
const stored = (page: Page) =>
  page.evaluate(async () => (await chrome.storage.local.get('chromeReHomeConfig')).chromeReHomeConfig as Config | undefined);
const seed = (page: Page, config: unknown) =>
  page.evaluate((value) => chrome.storage.local.set({ chromeReHomeConfig: value }), config);
const group = (page: Page, n = 1) => page.getByRole('group', { name: `Grouping rule ${n}`, exact: true });
const duplicate = (page: Page, n = 1) => page.getByRole('group', { name: `Duplicate rule ${n}`, exact: true });
const status = (page: Page) => page.locator('#editor-message');
const saved = (page: Page) => expect(status(page)).toHaveText('Saved');
const addGroupButton = (page: Page) => page.getByRole('button', { name: 'Add rule', exact: true });
const addPolicyButton = (page: Page) => page.getByRole('button', { name: 'Add policy', exact: true });
async function addGroup(page: Page, pattern = 'https://editor.test/*', name = 'Work') {
  await addGroupButton(page).click();
  const row = page.getByRole('group', { name: /^Grouping rule \d+$/ }).last();
  await row.getByLabel(/Applies to$/i).fill(pattern);
  const field = row.getByLabel(/group name$/i);
  await field.fill(name);
  await field.press('Enter');
  await saved(page);
}
async function addPolicy(page: Page, target = 'editor.test/*') {
  await addPolicyButton(page).click();
  const row = page.getByRole('group', { name: /^Duplicate rule \d+$/ }).last();
  const field = row.getByLabel(/Applies to$/i);
  await field.fill(target);
  await field.press('Enter');
  await saved(page);
  return row;
}
async function tabs(page: Page) {
  return page.evaluate(async () =>
    (await chrome.tabs.query({}))
      .map(({ id, groupId, windowId, index }) => ({ id, groupId, windowId, index }))
      .sort((a, b) => a.id! - b.id!),
  );
}
async function openPreview(page: Page) {
  await page.getByText('Test a URL', { exact: true }).click();
}

test('exports saved settings and imports the downloaded JSON in another profile', async ({
  editor: {page}, destination: {page: target},
}) => {
  await seed(page, { ...empty, enabled: true });
  await addGroup(page, 'editor.test/project', 'Project');
  await group(page).getByRole('checkbox', {name:/include subpages/i}).check();
  await saved(page);
  await addGroup(page, 'editor.test/*', 'Other');
  await addPolicy(page, 'editor.test/project/*');
  await page.getByRole('switch', {name:'Tab de-duplication'}).uncheck();
  await saved(page);
  const source = await stored(page);
  await addGroup(target, 'old.test/*', 'Old');
  const original = await stored(target);
  const exportButton = page.getByRole('button', {name:'Export JSON'});
  await expect(exportButton).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  const path = (await download.path())!;
  expect(download.suggestedFilename()).toMatch(/\.json$/);
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(source);
  const choose = async () => {
    const [picker] = await Promise.all([target.waitForEvent('filechooser'), target.getByRole('button', {name:'Import JSON'}).click()]);
    await picker.setFiles(path);
    await expect(target.getByRole('button', {name:'Replace settings'})).toBeVisible();
  };
  await choose();
  expect(await stored(target)).toEqual(original);
  await target.getByRole('button', {name:'Cancel', exact:true}).click();
  expect(await stored(target)).toEqual(original);
  await choose();
  await target.getByRole('button', {name:'Replace settings'}).click();
  await expect.poll(() => stored(target)).toEqual({ ...source, enabled:false });
  await target.reload();
  await expect(group(target).getByRole('checkbox', {name:/include subpages/i})).toBeChecked();
  await expect(duplicate(target).getByLabel(/Applies to$/i)).toHaveValue('https://editor.test/project/*');
});

test('import rejects malformed and newer backups before offering replacement', async ({editor:{page}}) => {
  await addGroup(page);
  const original = await stored(page);
  for (const [text, message] of [
    ['{', /valid JSON/i], ['{"schemaVersion":999}', /newer/i],
    [JSON.stringify({...original, groupingRules:[{}]}), /invalid|requires/i],
  ] as const) {
    await page.locator('#backup-file').setInputFiles({name:'backup.json', mimeType:'application/json', buffer:Buffer.from(text)});
    await expect(page.locator('#backup-message')).toHaveText(message);
    await expect(page.getByRole('button', {name:'Replace settings'})).toHaveCount(0);
    expect(await stored(page)).toEqual(original);
  }
});

test('import protects unsaved edits and requires a fresh review after saved settings change', async ({editor:{page}}) => {
  await addGroup(page);
  await addGroupButton(page).click();
  const file = {name:'backup.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(validV3))};
  await page.locator('#backup-file').setInputFiles(file);
  const replace = page.getByRole('button', {name:'Replace settings'});
  await expect(replace).toBeVisible();
  await expect(replace).toBeDisabled();
  await expect(page.locator('#backup-message')).toContainText('unsaved');
  await group(page, 2).getByRole('button', {name:/Delete grouping rule/}).click();
  await expect(replace).toBeEnabled();
  const changed = { ...empty, deduplicationEnabled:false };
  await seed(page, changed);
  await expect(page.locator('#backup-message')).toContainText('changed');
  await expect(replace).toHaveCount(0);
  expect(await stored(page)).toEqual(changed);
  await page.locator('#backup-file').setInputFiles(file);
  await replace.click();
  await expect.poll(() => stored(page)).toMatchObject({enabled:false, schemaVersion:5,
    groupingRules:[{id:'group-1'}, {id:'group-2'}], duplicateRules:[{id:'policy-1'}]});
});

test('keyboard edits keep the caret, commit on Enter or blur, and preserve ordered rules on reload', async ({
  editor: { page },
}) => {
  await addGroupButton(page).focus();
  await page.keyboard.press('Enter');
  const pattern = group(page).getByLabel(/Applies to$/i);
  await expect(pattern).toBeFocused();
  await pattern.pressSequentially('https://editor.test/*');
  await expect(pattern).toBeFocused();
  expect(await pattern.evaluate((input) => (input as HTMLInputElement).selectionStart)).toBe(21);
  const name = group(page).getByLabel(/group name$/i);
  await name.fill('Wok');
  await name.press('ArrowLeft');
  await name.pressSequentially('r');
  await expect(name).toHaveValue('Work');
  await expect(name).toBeFocused();
  expect(await stored(page)).toBeUndefined();
  // The first click after typing must both commit the field and add a new row.
  await addGroupButton(page).click();
  await expect(group(page, 2).getByLabel(/Applies to$/i)).toBeFocused();
  await group(page, 2)
    .getByLabel(/Applies to$/i)
    .fill('https://editor.test/specific/*');
  await group(page, 2)
    .getByLabel(/group name$/i)
    .fill('Specific');
  await group(page, 2)
    .getByLabel(/group name$/i)
    .press('Enter');
  await saved(page);
  await page.getByRole('button', { name: 'Move grouping rule 2 up', exact: true }).click();
  await expect(group(page, 1).getByLabel(/group name$/i)).toHaveValue('Specific');
  await expect(page.getByRole('button', { name: 'Move grouping rule 1 up', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Move grouping rule 1 down', exact: true })).toBeFocused();
  await group(page, 2)
    .getByLabel(/enabled$/i)
    .uncheck();
  await saved(page);
  const first = await addPolicy(page);
  await first.getByRole('button', { name: /comparison options/i }).click();
  const ignored = first.getByLabel(/ignored query parameters/i);
  await ignored.fill('utm_source');
  await ignored.press('Enter');
  await ignored.pressSequentially('Campaign');
  await expect(ignored).toHaveValue('utm_source\nCampaign');
  await first.getByLabel(/ignore fragment$/i).check();
  await saved(page);
  await first.getByLabel(/ignore trailing slash$/i).check();
  await saved(page);
  await first.getByLabel(/ignore query parameter order$/i).check();
  await saved(page);
  await addPolicy(page, 'other.test');
  await page.getByRole('button', { name: 'Move duplicate rule 2 up' }).click();
  await expect(duplicate(page).getByLabel(/Applies to$/i)).toHaveValue('other.test');
  await page.getByRole('button', { name: 'Delete duplicate rule 1' }).click();
  await expect(duplicate(page).getByLabel(/Applies to$/i)).toBeFocused();
  const config = await stored(page);
  expect(config).toMatchObject({
    ...empty,
    groupingRules: [
      { enabled: true, pattern: 'https://editor.test/specific/*', group: 'Specific' },
      { enabled: false, pattern: 'https://editor.test/*', group: 'Work' },
    ],
    duplicateRules: [
      {
        enabled: true,
        scope: 'origin',
        action: 'deduplicate',
        match: 'https://editor.test',
        ignoreQueryParameters: ['utm_source', 'Campaign'],
        ignoreFragment: true,
        ignoreTrailingSlash: true,
        sortQueryParameters: true,
      },
    ],
  });
  const ids = [...config!.groupingRules, ...config!.duplicateRules].map((row) => row.id);
  expect(new Set(ids).size).toBe(3);
  expect(ids.every(Boolean)).toBe(true);
  await page.reload();
  await expect(group(page, 2).getByLabel(/enabled$/i)).not.toBeChecked();
  await duplicate(page)
    .getByRole('button', { name: /comparison options/i })
    .click();
  await expect(duplicate(page).getByLabel(/ignored query parameters/i)).toHaveValue('utm_source\nCampaign');
  expect(await stored(page)).toEqual(config);
  await page.getByRole('button', { name: 'Delete grouping rule 2' }).click();
  await expect(group(page, 2)).toHaveCount(0);
  const remove = page.getByRole('button', { name: 'Delete grouping rule 1' });
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(addGroupButton(page)).toBeFocused();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(group(page).getByLabel(/group name$/i)).toHaveValue('Specific');
});

test('grouping describes Applies to while typing and saves the explicit whole-site shortcut', async ({ editor: { page } }) => {
  await addGroupButton(page).click();
  const row = group(page);
  const field = row.getByLabel(/Applies to$/i);
  await field.fill('https://editor.test/docs/*');
  await expect(row.getByText('Pages under /docs/ on editor.test')).toBeVisible();
  await field.fill('https://editor.test');
  await expect(row.getByText('Homepage with any query or fragment')).toBeVisible();
  await row.getByLabel(/group name$/i).fill('Reading');
  await row.getByRole('button', {name:'Use entire site'}).click();
  await expect(field).toHaveValue('https://editor.test/*');
  await expect(row.getByText('All HTTPS pages on editor.test')).toBeVisible();
  await saved(page);
  await page.reload();
  await expect(field).toHaveValue('https://editor.test/*');
  await openPreview(page);
  await page.getByLabel('URL to preview', {exact:true}).fill('https://editor.test/new#section');
  await expect(page.locator('#preview-grouping')).toContainText('Reading');
});

test('Include subpages persists one rule and agrees with live grouping at path boundaries', async ({editor:{context, page}}) => {
  const base = 'https://editor.test/team/project';
  await seed(page, { ...empty, enabled: true });
  await expect(page.getByRole('status')).toContainText('are on');
  await addGroup(page, base, 'Project');
  await addGroup(page, 'https://editor.test/team/*', 'Other');
  const scope = group(page).getByRole('checkbox', { name: /Include subpages/i });
  await expect(scope).toBeVisible();
  await expect(scope).not.toBeChecked();
  await expect(group(page, 2).getByRole('checkbox', {name: /Include subpages/i})).toHaveCount(0);
  await scope.check();
  await saved(page);
  await page.reload();
  await expect(scope).toBeChecked();
  await expect(group(page).getByLabel(/Applies to$/i)).toHaveValue(base);
  await openPreview(page);
  const preview = page.getByLabel('URL to preview', { exact: true });
  for (const [suffix, expected] of [['', 'Project'], ['/issues/42', 'Project'], ['-tools', 'Other']] as const) {
    const url = base + suffix;
    await preview.fill(url);
    await expect(page.locator('#preview-grouping')).toContainText(expected);
    const tab = await context.newPage();
    await tab.goto(url);
    await expect.poll(() => page.evaluate(async url => {
      const [current] = await chrome.tabs.query({ url });
      if (current && current.groupId >= 0) return (await chrome.tabGroups.get(current.groupId)).title;
    }, url)).toBe(expected);
  }
  await scope.uncheck();
  await saved(page);
  await preview.fill(base + '/issues/42');
  await expect(page.locator('#preview-grouping')).toHaveText('Grouping rule 2: Other');
  await preview.fill(base);
  await expect(page.locator('#preview-grouping')).toHaveText('Grouping rule 1: Project');
  await scope.check();
  await saved(page);
  const address = group(page).getByLabel(/Applies to$/i);
  await address.fill(base + '/*');
  await address.press('Enter');
  await saved(page);
  await expect(scope).toHaveCount(0);
  await expect(page.locator('#preview-grouping')).toHaveText('Grouping rule 2: Other');
});

test('both address fields accept shorthand, keep the caret and reopen with the saved scheme', async ({editor:{page}}) => {
  await addGroupButton(page).click();
  const field = group(page).getByLabel(/Applies to$/i);
  await field.pressSequentially('editor.test/thing');
  await expect(field).toHaveValue('editor.test/thing');
  await group(page).getByLabel(/group name$/i).fill('Reading');
  await group(page).getByLabel(/group name$/i).press('Enter');
  await saved(page);
  const policy = await addPolicy(page, 'editor.test/thing');
  await expect(policy.getByText('This exact URL only')).toBeVisible();
  await page.reload();
  await expect(field).toHaveValue('https://editor.test/thing');
  const policyField = duplicate(page).getByLabel(/Applies to$/i);
  await expect(policyField).toHaveValue('https://editor.test/thing');
  await policyField.fill('http://editor.test/thing');
  await policyField.press('Enter');
  await saved(page);
  expect((await stored(page))?.duplicateRules[0]?.match).toBe('http://editor.test/thing');
});

test('a pasted homepage stays exact until explicitly expanded, and a saved origin reopens as a whole site', async ({ editor: { page } }) => {
  const row = await addPolicy(page, 'https://editor.test');
  const field = row.getByLabel(/Applies to$/i);
  await expect(row.getByText('This homepage only')).toBeVisible();
  await expect(row.getByRole('button', { name:/comparison options/i })).toHaveCount(0);
  expect((await stored(page))?.duplicateRules[0]).toMatchObject({ scope:'url', match:'https://editor.test' });
  await row.getByRole('button', { name:'Use entire site' }).click();
  await expect(field).toHaveValue('https://editor.test/*');
  await saved(page);
  const savedConfig = await stored(page);
  expect(savedConfig?.duplicateRules[0]).toMatchObject({ scope:'origin', match:'https://editor.test' });
  await page.reload();
  await expect(field).toHaveValue('https://editor.test/*');
  await expect(row.getByText('All HTTPS pages on editor.test')).toBeVisible();
  await expect(row.getByRole('button', { name:/comparison options/i })).toBeVisible();
  expect(await stored(page)).toEqual(savedConfig);
});

test('previews real rules and allow exceptions without modifying storage, tabs, or requesting URLs', async ({
  editor: { page },
}) => {
  await addGroup(page, 'https://editor.test/*', '<img src=x onerror=alert(1)>');
  await addGroup(page, 'https://editor.test/specific/*', 'Specific');
  const policy = await addPolicy(page);
  await policy.getByRole('button', { name: /comparison options/i }).click();
  await policy.getByLabel(/ignored query parameters/i).fill('utm');
  await policy.getByLabel(/ignore fragment$/i).check();
  await saved(page);
  const beforeTabs = await tabs(page);
  let requests = 0;
  page.on('request', () => {
    requests++;
  });
  const bytes = JSON.stringify(await stored(page));
  await openPreview(page);
  await page.getByLabel('URL to preview', { exact: true }).fill('https://editor.test/specific/a?utm=one#left');
  await page.getByLabel('Compare with URL', { exact: true }).fill('https://editor.test/specific/a?utm=two#right');
  await expect(page.locator('#preview-grouping')).toHaveText('Grouping rule 1: <img src=x onerror=alert(1)>');
  expect(await page.locator('#preview-grouping img').count()).toBe(0);
  await expect(page.locator('#preview-comparison')).toHaveText('Equivalent duplicate URLs');
  await expect(page.locator('#preview-duplicate-left')).toHaveText('Duplicate rule 1: https://editor.test/*');
  expect(JSON.stringify(await stored(page))).toBe(bytes);
  await page.getByRole('button', { name: 'Move grouping rule 2 up' }).click();
  await expect(page.locator('#preview-grouping')).toHaveText('Grouping rule 1: Specific');
  await group(page)
    .getByLabel(/enabled$/i)
    .uncheck();
  await expect(page.locator('#preview-grouping')).toContainText('Grouping rule 2:');
  await policy.getByLabel(/action$/i).selectOption('allow');
  await expect(page.locator('#preview-comparison')).toContainText('Allow duplicates');
  await expect(policy.getByLabel(/ignore fragment$/i)).toBeHidden();
  await policy.getByLabel(/enabled$/i).uncheck();
  await expect(page.locator('#preview-comparison')).toHaveText('Distinct URLs');
  await expect(page.locator('#preview-duplicate-left')).toHaveText('Conservative duplicate comparison');
  await page.getByLabel('URL to preview', { exact: true }).fill('bad url');
  await expect(page.locator('#preview-grouping')).toHaveText('Invalid or unsupported URL');
  await page.getByLabel('URL to preview', { exact: true }).fill('https://elsewhere.test/a');
  await expect(page.locator('#preview-grouping')).toHaveText('No grouping rule matches');
  expect(await tabs(page)).toEqual(beforeTabs);
  expect(requests).toBe(0);
});

test('inline feedback aligns with its field and keeps the rule controls still', async ({editor:{page}}) => {
  await addGroupButton(page).click();
  const row = group(page);
  const match = row.getByLabel(/Applies to$/i);
  const name = row.getByLabel(/group name$/i);
  for (const width of [1100, 600]) {
    await page.setViewportSize({width, height:800});
    await match.fill('');
    await name.fill('');
    await expect(match).toHaveAccessibleDescription('Enter a site or URL pattern.');
    await expect(name).toHaveAccessibleDescription('Enter a group name.');
    const height = (await row.boundingBox())!.height;
    await match.fill('example.com/*');
    await expect(match).toHaveAccessibleDescription('All HTTPS pages on example.com');
    await expect(match).toHaveAttribute('aria-invalid', 'false');
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await name.fill('Reading');
    expect((await row.boundingBox())!.height).toBeCloseTo(height, 0);
    const urlBox = (await match.boundingBox())!;
    for (const control of ['enabled', 'up', 'down']) {
      const box = (await row.locator(`[name="${control}"]`).boundingBox())!;
      expect(box.y + box.height / 2).toBeCloseTo(urlBox.y + urlBox.height / 2, 0);
    }
    for (const [input, slot] of [[match, '.target-help'], [name, '.group-feedback']] as const) {
      const field = (await input.boundingBox())!;
      const feedback = (await row.locator(slot).boundingBox())!;
      expect(feedback.x).toBeCloseTo(field.x, 0);
      expect(feedback.y).toBeGreaterThanOrEqual(field.y + field.height);
    }
  }
});

test('ignore all query parameters saves independently and retains selective settings', async ({ editor: { page } }) => {
  const row = await addPolicy(page);
  const options = row.getByRole('button', { name: /comparison options/i });
  const all = row.getByLabel(/ignore all query parameters$/i);
  const names = row.getByLabel(/ignored query parameters$/i);
  const sort = row.getByLabel(/ignore query parameter order$/i);
  await options.click();
  await names.fill('tracking');
  await sort.check();
  await saved(page);
  await all.check();
  await expect.poll(async () => (await stored(page))?.duplicateRules[0]?.ignoreAllQueryParameters).toBe(true);
  await page.reload();
  await options.click();
  await expect(all).toBeChecked();
  await expect(names).toBeDisabled();
  await expect(sort).toBeDisabled();
  await openPreview(page);
  await page.locator('#preview-url').fill('editor.test/search?a=1');
  await page.locator('#preview-compare-url').fill('editor.test/search?b=2');
  await expect(page.locator('#preview-explanation')).toContainText('ignores the differences in query parameters');
  await all.uncheck();
  await saved(page);
  await expect(names).toBeEnabled();
  await expect(names).toHaveValue('tracking');
  await expect(sort).toBeEnabled();
  await expect(sort).toBeChecked();
  await expect(page.locator('#preview-explanation')).toContainText('query strings differ');
});

test('invalid edits including disabled rows stay local and bounds remain accessible', async ({ editor: { page } }) => {
  await addGroupButton(page).click();
  await group(page)
    .getByLabel(/enabled$/i)
    .uncheck();
  const pattern = group(page).getByLabel(/Applies to$/i);
  await expect(pattern).toHaveAttribute('aria-invalid', 'true');
  await expect(pattern).toHaveAttribute('aria-describedby', /-match-feedback$/);
  await expect(pattern).toHaveAttribute('maxlength', '2048');
  await expect(group(page).getByLabel(/group name$/i)).toHaveAttribute('maxlength', '80');
  expect(await stored(page)).toBeUndefined();
  const row = await addPolicy(page);
  await expect(row.getByLabel(/Applies to$/i)).toHaveAttribute('maxlength', '2048');
  await row.getByRole('button', { name: /comparison options/i }).click();
  const names = row.getByLabel(/ignored query parameters/i);
  await expect(names).toHaveAttribute('maxlength', '25699');
  await names.fill('valid');
  await names.blur();
  await saved(page);
  await openPreview(page);
  for (const invalid of [
    'utm\n\nother',
    'utm\nutm',
    'x'.repeat(257),
    Array.from({ length: 101 }, (_, i) => `q${i}`).join('\n'),
  ]) {
    await names.fill(invalid);
    await names.blur();
    await expect(names).toHaveAttribute('aria-invalid', 'true');
    await expect(names).toHaveValue(invalid);
    await expect(page.locator('#preview-grouping')).toHaveText('Fix rule errors to preview.');
    expect((await stored(page))?.duplicateRules[0]?.ignoreQueryParameters).toEqual(['valid']);
  }
  await names.fill('');
  await names.blur();
  await saved(page);
  expect((await stored(page))?.duplicateRules[0]?.ignoreQueryParameters).toEqual([]);
  await page.getByRole('button', { name: 'Delete grouping rule 1' }).click();
  await seed(page, {
    ...empty,
    groupingRules: Array.from({ length: 100 }, (_, i) => ({
      id: `g-${i}`,
      enabled: false,
      pattern: `https://editor.test/${i}`,
      group: String(i),
    })),
    duplicateRules: Array.from({ length: 100 }, (_, i) => ({
      id: `p-${i}`,
      enabled: false,
      scope: 'host',
      action: 'deduplicate',
      match: `host${i}.test`,
      ignoreQueryParameters: [],
      ignoreFragment: false,
      ignoreTrailingSlash: false,
      sortQueryParameters: false,
    })),
  });
  await expect(addGroupButton(page)).toBeDisabled();
  await expect(addPolicyButton(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Move grouping rule 100 down' })).toBeDisabled();
});

test('edits propagate while overlapping edits preserve the local draft and surface a conflict', async ({
  editor: { context, page, url },
}) => {
  await addGroup(page);
  const second = await context.newPage();
  await second.goto(url);
  const local = group(second).getByLabel(/group name$/i);
  await expect(local).toHaveValue('Work');
  await local.fill('Second draft');
  const other = group(page).getByLabel(/group name$/i);
  await other.fill('First saved');
  await other.press('Enter');
  await saved(page);
  await local.press('Enter');
  await expect(status(second)).toContainText('changed elsewhere');
  await expect(local).toHaveValue('Second draft');
  expect((await stored(page))?.groupingRules[0]?.group).toBe('First saved');
  await second.getByRole('button', { name: 'Use saved value' }).click();
  await expect(local).toHaveValue('First saved');
});

test('failed autosave keeps the draft and preview input until retry succeeds', async ({ editor: { context, page } }) => {
  await seed(page, empty);
  await addGroup(page);
  await openPreview(page);
  const preview = page.getByLabel('URL to preview', { exact: true });
  await preview.fill('https://editor.test/retained');
  await context.serviceWorkers()[0]!.evaluate(() => {
    const original = chrome.storage.local.set.bind(chrome.storage.local);
    let fail = true;
    chrome.storage.local.set = ((value: Record<string, unknown>) => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error('injected failure'));
      }
      return original(value);
    }) as typeof chrome.storage.local.set;
  });
  const name = group(page).getByLabel(/group name$/i);
  await name.fill('Changed');
  await name.press('Enter');
  await expect(status(page)).toContainText('Couldn’t');
  await expect(name).toHaveValue('Changed');
  await expect(preview).toHaveValue('https://editor.test/retained');
  expect((await stored(page))?.groupingRules[0]?.group).toBe('Work');
  await page.keyboard.press('Tab');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await saved(page);
  expect((await stored(page))?.groupingRules[0]?.group).toBe('Changed');
});

test('legacy settings are read-only on load; saved grouping rules and independent switches affect navigation', async ({
  editor: { context, page },
}) => {
  await seed(page, validV3);
  await expect(page.getByRole('status')).toContainText('are on');
  const bytes = JSON.stringify(await stored(page));
  await page.reload();
  await expect(page.getByRole('status')).toContainText('are on');
  expect(JSON.stringify(await stored(page))).toBe(bytes);
  await seed(page, { ...empty, enabled: true });
  await expect(group(page)).toHaveCount(0);
  await addGroup(page);
  expect((await stored(page))?.enabled).toBe(true);
  const first = await context.newPage();
  await first.goto('https://editor.test/active');
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => chrome.tabs.query({}))).find((tab) => tab.url === 'https://editor.test/active')?.groupId,
    )
    .toBeGreaterThanOrEqual(0);
  const active = (await page.evaluate(() => chrome.tabs.query({}))).find((tab) => tab.url === 'https://editor.test/active')!;
  expect(await page.evaluate((id) => chrome.tabGroups.get(id).then((value) => value.title), active.groupId)).toBe('Work');
  await group(page)
    .getByLabel(/enabled$/i)
    .uncheck();
  await saved(page);
  await page.getByRole('switch', { name: 'Auto-grouping tabs', exact: true }).uncheck();
  await saved(page);
  await expect(page.getByRole('switch', { name: 'Tab de-duplication', exact: true })).toBeChecked();
  const other = await context.newPage();
  await other.goto('https://editor.test/disabled');
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => chrome.tabs.query({}))).find((tab) => tab.url === 'https://editor.test/disabled')?.status,
    )
    .toBe('complete');
  expect(
    (await page.evaluate(() => chrome.tabs.query({}))).find((tab) => tab.url === 'https://editor.test/disabled')?.groupId,
  ).toBe(-1);
});

test('captures light dark wide and narrow editor layouts', async ({ editor: { page } }, info) => {
  await addGroup(page);
  const row = await addPolicy(page);
  await row.getByRole('button', { name: /comparison options/i }).click();
  await row.getByLabel(/ignored query parameters/i).fill('utm_source\nutm_campaign');
  await row.getByLabel(/ignore fragment$/i).check();
  await saved(page);
  await openPreview(page);
  await page.getByLabel('URL to preview', { exact: true }).fill('https://editor.test/project?utm_source=mail#notes');
  await page.getByLabel('Compare with URL', { exact: true }).fill('https://editor.test/project?utm_source=chat#top');
  await expect(page.getByRole('heading', { name: 'ChromeReHome / Settings' })).toHaveCount(1);
  await expect(page.getByRole('switch')).toHaveCount(2);
  for (const colorScheme of ['light', 'dark'] as const)
    for (const width of [1280, 390]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(page.locator('#preview-comparison')).toBeInViewport();
      const path = info.outputPath(`${colorScheme}-${width}.png`);
      await page.screenshot({ path });
      await info.attach(`${colorScheme}-${width}`, { path, contentType: 'image/png' });
      if (width === 390) {
        await page.setViewportSize({ width, height: 900 });
        await page.locator('#preview-comparison').scrollIntoViewIfNeeded();
        const crop = info.outputPath(`${colorScheme}-${width}-preview.png`);
        await page.screenshot({ path: crop });
        await info.attach(`${colorScheme}-${width}-preview`, { path: crop, contentType: 'image/png' });
      }
    }
});

test('worker pause preserves a dirty local field and committing it preserves pause', async ({ editor: { page } }) => {
  await seed(page, { ...empty, enabled: true });
  await expect(page.getByRole('status')).toContainText('are on');
  await addGroup(page);
  const name = group(page).getByLabel(/group name$/i);
  await name.fill('Local');
  const pause = await page.evaluate(async () => {
    const current = await chrome.runtime.sendMessage({ kind: 'get-status' });
    return chrome.runtime.sendMessage({ kind: 'set-enabled', expected: current.status.version, enabled: false });
  });
  expect(pause).toMatchObject({ kind: 'ok', status: { phase: 'paused', savedEnabled: false } });
  await expect(page.getByRole('status')).toContainText('are paused');
  await expect(name).toHaveValue('Local');
  await name.press('Enter');
  await saved(page);
  expect(await stored(page)).toMatchObject({
    ...empty,
    groupingRules: [{ enabled: true, pattern: 'https://editor.test/*', group: 'Local' }],
  });
});

test('removing a tab exception affects one feature and undo requires a live tab', async ({ editor: { page, context } }) => {
  const tab = await context.newPage();
  await tab.goto('https://editor.test/protected');
  const id = await page.evaluate(async () => {
    const [target] = await chrome.tabs.query({ url: 'https://editor.test/protected' });
    const tabId = target!.id!;
    const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
    for (const feature of ['skipGrouping', 'allowDuplicates']) {
      const current = await chrome.runtime.sendMessage({ kind: 'get-status' });
      const result = await chrome.runtime.sendMessage({
        kind: 'set-tab-protected',
        expected: current.status.version,
        feature,
        protected: true,
        target: { tabId, windowId: target!.windowId, incognito: target!.incognito, documentId: frame!.documentId },
      });
      if (result.kind !== 'ok') throw new Error('Protection fixture failed.');
    }
    return tabId;
  });
  const grouping = page.getByRole('button', { name: 'Remove auto-grouping exception for Editor fixture' });
  const duplicates = page.getByRole('button', { name: 'Remove de-duplication exception for Editor fixture' });
  await expect(grouping).toBeVisible();
  await expect(duplicates).toBeVisible();
  await addGroup(page);
  await addPolicy(page, 'https://editor.test/*');
  for (const width of [1080, 420]) {
    await page.setViewportSize({width, height:800});
    for (const list of ['groupingRules', 'duplicateRules']) {
      const table = page.locator('#' + list);
      const savedDelete = await table.locator('.rule .delete').boundingBox();
      const sessionDelete = await table.locator('.exception .delete').boundingBox();
      expect(sessionDelete!.x).toBeCloseTo(savedDelete!.x, 0);
      expect(sessionDelete!.width).toBe(savedDelete!.width);
    }
  }
  const comparison = page.getByRole('button', {name:/Comparison options for duplicate rule 1/i});
  await expect(comparison).toHaveText('Comparison options');
  await comparison.click();
  await expect(comparison).toHaveAttribute('aria-expanded','true');
  await expect(page.getByLabel(/ignore fragment$/i)).toBeVisible();
  await grouping.click();
  await expect(grouping).toHaveCount(0);
  await expect(duplicates).toBeVisible();
  expect(await page.evaluate(async (id) => (await chrome.tabs.get(id)).id, id)).toBe(id);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(grouping).toBeVisible();
  await duplicates.click();
  await expect(duplicates).toHaveCount(0);
  await expect(grouping).toBeVisible();
  await tab.close();
  await expect(grouping).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByText('Couldn’t verify this tab exception.', { exact: false })).toBeVisible();
  await expect(duplicates).toHaveCount(0);
});
