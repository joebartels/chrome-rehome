import { createControlClient } from '../controls/client';
import { createSettingsExceptions } from '../browser/settings-exceptions';
import { createChromeConfigStorage } from '../browser/config-storage';
import { createConfigRepository } from '../config/repository';
import { mountOptions } from './view';

const version = document.getElementById('extension-version');
if (version) version.textContent = `Version ${chrome.runtime.getManifest().version}`;

const client = createControlClient(chrome.runtime);
const storage = createChromeConfigStorage(chrome);
const repository = createConfigRepository({ read: storage.read, subscribe: storage.subscribe,
  async write() { throw new Error('Options writes require the worker.'); } });

const options = mountOptions({
  heading: document.getElementById('status-heading')!,
  message: document.getElementById('status-message')!,
  ...(document.getElementById('editor') ? { editor: document.getElementById('editor')! } : {}),
}, repository, async edit => (await client.editSettings(edit)).kind, createSettingsExceptions(chrome));

window.addEventListener('pagehide', () => { options.dispose(); }, { once: true });
