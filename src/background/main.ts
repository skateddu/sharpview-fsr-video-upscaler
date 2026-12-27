// Background: shortcuts, per-tab badge, the tab's site for content scripts, onboarding.
import { QUALITIES } from '../core/modes';
import {
  isSiteEnabled,
  loadSettings,
  normalizeHost,
  onSettingsChanged,
  qualityOn,
  setQualityOn,
  updateSettings,
  type Settings,
} from '../shared/settings';
import { hasSiteAccess, openOnboarding } from '../shared/permissions';
import { log } from '../shared/log';
import type { Message } from '../shared/messages';

/** Current settings: loaded once per background lifetime, then kept up to date by onChanged. */
let settings = loadSettings();

async function updateBadge(tabId: number, url: string | undefined): Promise<void> {
  const s = await settings;
  const host = normalizeHost(url);
  // ON: active · OFF: excluded on this site · empty: turned off, or not a web page.
  const text = !s.enabled || !host ? '' : isSiteEnabled(s, host) ? 'ON' : 'OFF';
  await Promise.all([
    browser.action.setBadgeText({ tabId, text }),
    browser.action.setBadgeBackgroundColor({ tabId, color: text === 'ON' ? '#2b7a39' : '#868e96' }),
  ]);
}

async function updateAllBadges(): Promise<void> {
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map((t) => (t.id === undefined ? null : updateBadge(t.id, t.url))));
}

browser.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.status === 'loading') updateBadge(tabId, tab.url);
});
browser.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await browser.tabs.get(tabId);
  updateBadge(tabId, tab.url);
});

browser.runtime.onMessage.addListener((message: Message, sender) => {
  if (message?.type === 'get-site') return Promise.resolve(normalizeHost(sender.tab?.url));
});

/**
 * Shortcuts: each change starts from the current value, queued (see updateSettings). `host` is
 * the active tab's site: the quality shortcut changes that site's quality when it has its own.
 */
const COMMANDS: Record<string, (s: Settings, host: string | null) => Partial<Settings>> = {
  toggle: (s) => ({ enabled: !s.enabled }),
  'toggle-quality': (s, host) => {
    const next = QUALITIES[(QUALITIES.indexOf(qualityOn(s, host)) + 1) % QUALITIES.length];
    return { ...setQualityOn(s, host, next), enabled: true };
  },
  'toggle-info': (s) => ({ showInfo: !s.showInfo }),
  'toggle-compare': (s) => ({ compare: !s.compare }),
  'toggle-deband': (s) => ({ deband: !s.deband }),
};

browser.commands.onCommand.addListener((command, tab) => {
  const change = COMMANDS[command];
  const host = normalizeHost(tab?.url);
  if (change) updateSettings((s) => change(s, host));
});

browser.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install' && !(await hasSiteAccess())) await openOnboarding();
});

onSettingsChanged((s) => {
  settings = Promise.resolve(s);
  updateAllBadges();
});
updateAllBadges();
Promise.all([settings, hasSiteAccess()]).then(([s, granted]) =>
  log('background started:', s.enabled ? 'on' : 'off', '· site access', granted ? 'granted' : 'NOT granted'),
);
