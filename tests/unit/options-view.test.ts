import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOptionsView, mountOptions } from '../../src/options/view';
import { createConfigRepository } from '../../src/config/repository';
import { parseConfig } from '../../src/config/schema';

function elements() {
  return { heading: { textContent: '' }, message: { textContent: '', dataset: {} as Record<string, string> } };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('options status', () => {
  it.each([true, false])('truthful enabled/disabled replacement status enabled=%s', (enabled) => {
    const view = createOptionsView(parseConfig({ schemaVersion: 4, enabled, groupingRules: [], duplicateRules: [] }));
    expect(view.heading).toContain('ChromeReHome / Settings');
    expect(view.message).toContain(enabled ? 'are on' : 'are paused');
    expect(view.message).toBe(enabled ? 'Auto-grouping and tab de-duplication are on. Older duplicate tabs may close after verified placement. Interrupted operations may pause processing until Chrome restarts.' : 'Auto-grouping and tab de-duplication are paused. Turn on Processing in the toolbar popup to resume.');
    expect(view.severity).toBe('info');
  });

  it.each([
    [{}, /invalid.*restore|restore.*invalid/i],
    [{ schemaVersion: 99, enabled: true }, /update.*extension|newer.*extension/i],
  ] as const)('gives actionable unavailable status for %j without writes', async (raw, message) => {
    const write = vi.fn();
    const repository = createConfigRepository({ read: async () => raw, write, subscribe: () => () => {} });
    const target = elements();
    const mounted = mountOptions(target, repository);
    await mounted.ready;
    expect(target.heading.textContent).toContain('ChromeReHome / Settings');
    expect(target.message.textContent).toMatch(message);
    expect(target.message.dataset.severity).toBe('error');
    expect(target.message.textContent).toContain('Automatic processing is unavailable.');
    expect(target.message.textContent).not.toContain('never closed');
    expect(write).not.toHaveBeenCalled();
    mounted.dispose();
  });

  it('renders storage failure as actionable text', () => {
    expect(createOptionsView({ kind: 'unavailable', reason: 'storage', message: '<img src=x onerror=alert(1)>' }))
      .toMatchObject({ severity: 'error', message: expect.stringMatching(/reload|try again/i) });
  });

  it('the options entry updates from local storage and disposes on page teardown', async () => {
    const target = elements();
    const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>();
    let enabled = false;
    let teardown!: () => void;
    const write = vi.fn(async () => {});
    const version = { textContent: '' };
    vi.stubGlobal('document', { getElementById: (id: string) => id === 'extension-version' ? version : id === 'status-heading' ? target.heading : id === 'status-message' ? target.message : null });
    vi.stubGlobal('window', { addEventListener: (name: string, listener: () => void) => {
      expect(name).toBe('pagehide');
      teardown = listener;
    } });
    vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '3.2.1' }) }, storage: {
      local: { get: async () => ({ chromeReHomeConfig: { schemaVersion: 4, enabled, groupingRules: [], duplicateRules: [] } }), set: write },
      onChanged: {
        addListener: (listener: (changes: Record<string, unknown>, area: string) => void) => { listeners.add(listener); },
        removeListener: (listener: (changes: Record<string, unknown>, area: string) => void) => { listeners.delete(listener); },
      },
    } });
    await import('../../src/options/index');
    expect(version.textContent).toBe('Version 3.2.1');
    await vi.waitFor(() => expect(target.message.textContent).toContain('are paused'));
    enabled = true;
    for (const listener of listeners) listener({ chromeReHomeConfig: {} }, 'local');
    await vi.waitFor(() => expect(target.message.textContent).toContain('are on'));
    teardown();
    expect(listeners.size).toBe(0);
    expect(write).not.toHaveBeenCalled();
  });

  it('subscribes before loading and tears down the repository on disposal', async () => {
    let resolve!: (value: unknown) => void;
    const detach = vi.fn();
    const repository = createConfigRepository({
      read: () => new Promise((done) => { resolve = done; }),
      write: async () => {}, subscribe: () => detach,
    });
    const target = elements();
    const mounted = mountOptions(target, repository);
    await repository.save({ schemaVersion: 4, enabled: true, groupingRules: [], duplicateRules: [] });
    expect(target.message.textContent).toContain('are on');
    resolve({ schemaVersion: 4, enabled: false, groupingRules: [], duplicateRules: [] });
    await mounted.ready;
    expect(target.message.textContent).toContain('are on');
    mounted.dispose();
    mounted.dispose();
    await repository.save({ schemaVersion: 4, enabled: false, groupingRules: [], duplicateRules: [] });
    expect(target.message.textContent).toContain('are on');
    expect(detach).toHaveBeenCalledTimes(1);
  });
});
