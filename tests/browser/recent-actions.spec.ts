import { test, expect, chromium } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

test('only processed navigations produce actions and a reopened duplicate survives processing', async () => {
  const profile = await mkdtemp(join(tmpdir(),'chromerehome-actions-'));
  const dist = resolve('dist');
  const context = await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,
    args:[`--disable-extensions-except=${dist}`,`--load-extension=${dist}`]});
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const extension = new URL(worker.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extension}/popup/index.html`);
    await expect(page.getByText('No actions this session.')).toBeVisible();
    const base = 'https://actions.test';
    await context.route(base+'/**', route => route.fulfill({contentType:'text/html', body:'<title>Actions trial</title><a href="/article">Read article</a>'}));
    const first = await context.newPage(); await first.goto(base+'/links');
    const second = await context.newPage(); await second.goto(base+'/links');
    await expect(page.locator('#recent-list li')).toHaveCount(0);
    await page.evaluate(() => chrome.storage.local.set({chromeReHomeConfig:{schemaVersion:5,enabled:true,groupingEnabled:true,deduplicationEnabled:true,
      groupingRules:[{id:'work',enabled:true,pattern:'https://actions.test/article',group:'Work'}],duplicateRules:[]}}));
    await expect(page.locator('#status-heading')).toHaveText('Active');
    await first.getByRole('link').click();
    await page.getByRole('button',{name:'Undo move',exact:true}).click();
    await expect(page.getByRole('button',{name:'Move undone'})).toBeVisible();
    await second.getByRole('link').click();
    await page.getByRole('button',{name:'Reopen tab',exact:true}).click();
    await expect(page.getByRole('button',{name:'Reopened',exact:true})).toBeVisible();
    await expect.poll(() => page.evaluate(async() => (await chrome.tabs.query({url:'https://actions.test/article'})).length)).toBe(2);
    const protectedCopies = await page.evaluate(async() => {
      const {chromeReHomeProtections} = await chrome.storage.session.get('chromeReHomeProtections') as {chromeReHomeProtections:{tabs:{tabId:number; only:string}[]}};
      return Promise.all(chromeReHomeProtections.tabs.map(async (tab: {tabId:number; only:string}) => ({only:tab.only,url:(await chrome.tabs.get(tab.tabId)).url})));
    });
    expect(protectedCopies).toContainEqual({only:'allowDuplicates',url:base+'/article'});
  } finally { await context.close(); await rm(profile,{recursive:true,force:true}); }
});
