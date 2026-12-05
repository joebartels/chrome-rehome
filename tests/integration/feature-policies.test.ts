import { expect, it, vi } from 'vitest';
import type { Config, ConfigDuplicateRule } from '../../src/config/schema';
import { linkInput, placementConsumerFixture } from '../fixtures/placement-consumer';
import { tab } from '../fixtures/placement';

const rules: Config['groupingRules'] = [
  { id: 'reference', enabled: true, pattern: '*://*/*', group: 'Reference' },
];
const allowHost: ConfigDuplicateRule = {
  id: 'keep-guides', enabled: true, action: 'allow', scope: 'host', match: 'guide.example.com',
  ignoreFragment: false, ignoreQueryParameters: [], ignoreTrailingSlash: false, sortQueryParameters: false,
};

function config(groupingEnabled: boolean, deduplicationEnabled: boolean, duplicateRules: Config['duplicateRules'] = []): Config {
  return { schemaVersion: 5, enabled: true, groupingEnabled, deduplicationEnabled, groupingRules: rules, duplicateRules };
}

function copies(config: Config, incoming: string, older = incoming) {
  return placementConsumerFixture(config, true, undefined, {
    tabs: [tab(1, 0, { url: incoming }), tab(2, 0, { url: older, windowId: 20 })], groups: [],
  });
}

it.each([
  { grouping: false, deduplication: false, location: 10, grouped: false, removed: [] },
  { grouping: true,  deduplication: false, location: 10, grouped: true,  removed: [] },
  { grouping: false, deduplication: true,  location: 20, grouped: false, removed: [2] },
  { grouping: true,  deduplication: true,  location: 20, grouped: false, removed: [2] },
])('with grouping=$grouping and de-duplication=$deduplication the incoming tab ends in window $location',
  async ({ grouping, deduplication, location, grouped, removed }) => {
    const url = 'https://guide.example.com/article';
    const f = copies(config(grouping, deduplication), url);
    const read = vi.spyOn(f.port, 'read');
    const presentation = vi.spyOn(f.port, 'readPresentation');
    await f.coordinator.handle(linkInput(1, 1, url));
    if (!grouping && !deduplication) {
      expect(read).not.toHaveBeenCalled();
      expect(presentation).not.toHaveBeenCalled();
      expect(f.frames).toEqual([]);
      expect(f.mutations).toEqual([]);
    }
    expect(f.removed).toEqual(removed);
    const snapshot = await f.port.read();
    const winner = snapshot.tabs.find(tab => tab.id === 1);
    const group = snapshot.groups.find(group => group.id === winner?.groupId);
    expect(winner?.windowId).toBe(location);
    expect(group?.title).toBe(grouped ? 'Reference' : undefined);
    expect(snapshot.tabs.map(tab => tab.id).sort()).toEqual(removed.length ? [1] : [1, 2]);
  });

it('allows copies on an exact host and still groups the incoming copy in its own window', async () => {
  const url = 'https://guide.example.com:8443/article';
  const settings = { ...config(true, true, [allowHost]), groupingRules: [
    { id: 'guide', enabled: true, pattern: 'https://guide.example.com:8443/*', group: 'Reference' },
  ] };
  const f = copies(settings, url);
  await f.coordinator.handle(linkInput(1, 1, url));
  const snapshot = await f.port.read();
  const group = snapshot.groups.find(group => group.title === 'Reference');
  expect(group?.windowId).toBe(10);
  expect(snapshot.tabs).toMatchObject([
    { id: 1, windowId: 10, groupId: group!.id }, { id: 2, windowId: 20, groupId: -1 },
  ]);
  expect(f.removed).toEqual([]);
});

it('a host allowance for the parent leaves de-duplication active on its subdomain', async () => {
  const url = 'https://drafts.guide.example.com/article';
  const f = copies(config(true, true, [allowHost]), url);
  await f.coordinator.handle(linkInput(1, 1, url));
  const snapshot = await f.port.read();
  expect(f.removed).toEqual([2]);
  expect(snapshot.tabs).toMatchObject([{ id: 1, windowId: 20, groupId: -1 }]);
  expect(snapshot.groups).toEqual([]);
});

it('never uses an exact-URL exemption as an anchor for a broader normalization policy', async () => {
  const incoming = 'https://guide.example.com/article';
  const older = incoming + '#protected';
  const comparison = { ...allowHost, action: 'deduplicate' as const, ignoreFragment: true };
  const allowance = { ...allowHost, id: 'keep-draft', scope: 'url' as const, match: older };
  const f = copies(config(false, true, [comparison, allowance]), incoming, older);
  const presentation = vi.spyOn(f.port, 'readPresentation');
  await f.coordinator.handle(linkInput(1, 1, incoming));
  expect(f.frames).toEqual([]);
  expect(presentation).not.toHaveBeenCalled();
  expect(f.mutations).toEqual([]);
  expect(f.removed).toEqual([]);
  expect((await f.port.read()).tabs).toMatchObject([{ id: 1, windowId: 10 }, { id: 2, windowId: 20 }]);
});
