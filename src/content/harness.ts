// Test entry: the content script logic without extension APIs, driven by scripts/e2e.mjs.
import { Controller } from './controller';
import { DEFAULT_SETTINGS, normalizeHost, normalizeSettings, settingsOn, type Settings } from '../shared/schema';

let settings: Settings = { ...DEFAULT_SETTINGS, showInfo: true };
const controller = new Controller();
// As in main.ts: the page's own site, for the per-site quality.
const apply = () => controller.setSettings(settingsOn(settings, normalizeHost(location.href)), settings.enabled);
apply();

(globalThis as any).__videoUpscaler = {
  set(patch: Partial<Settings>) {
    settings = normalizeSettings({ ...settings, ...patch });
    apply();
  },
  status: () => controller.snapshot(),
  degrade: () => controller.degradeAll(),
};
