import type { ChosenQuality } from '../core/modes';
import {
  DEFAULT_SETTINGS,
  INFO_POSITION_CHOICES,
  MAX_OUTPUT_CHOICES,
  MIN_SCALE_CHOICES,
  loadSettings,
  normalizeHost,
  onSettingsChanged,
  saveSettings,
  type InfoPosition,
  type Settings,
  type SiteMode,
} from '../shared/settings';
import { localizePage, t } from '../shared/i18n';
import { openShortcutSettings, renderShortcuts, shortcutSettingsAvailable } from '../shared/shortcuts';
import { addQualityOptions, byId as $ } from '../shared/dom';

const radios = [...document.querySelectorAll<HTMLInputElement>('input[name=siteMode]')];
const blocked = $<HTMLTextAreaElement>('blockedSites');
const allowed = $<HTMLTextAreaElement>('allowedSites');
const minScale = $<HTMLSelectElement>('minScale');
const sharpenNative = $<HTMLInputElement>('sharpenNative');
const maxOutput = $<HTMLSelectElement>('maxOutput');
const siteQualities = $<HTMLTableElement>('site-qualities');
const infoPosition = $<HTMLSelectElement>('infoPosition');
const infoCompact = $<HTMLInputElement>('infoCompact');
const saved = $<HTMLElement>('saved');
const ignored = $<HTMLElement>('ignored');

localizePage();
document.title = t('optionsTitle');
for (const c of MIN_SCALE_CHOICES) minScale.add(new Option(t(c.labelKey), String(c.value)));
for (const c of INFO_POSITION_CHOICES) infoPosition.add(new Option(t(c.labelKey), c.value));
for (const c of MAX_OUTPUT_CHOICES) maxOutput.add(new Option(t(c.labelKey), String(c.value)));

let settings: Settings;
let savedTimer = 0;

function render(): void {
  for (const r of radios) r.checked = r.value === settings.siteMode;
  // Do not overwrite a list while it is being edited.
  if (document.activeElement !== blocked) blocked.value = settings.blockedSites.join('\n');
  if (document.activeElement !== allowed) allowed.value = settings.allowedSites.join('\n');
  $('blocked-field').classList.toggle('inactive', settings.siteMode !== 'all');
  $('allowed-field').classList.toggle('inactive', settings.siteMode !== 'allowlist');
  // A value outside the list (set by hand or by a future version) stays visible.
  const value = String(settings.minScale);
  if (![...minScale.options].some((opt) => opt.value === value)) minScale.add(new Option(`×${value}`, value));
  minScale.value = value;
  sharpenNative.checked = settings.sharpenNative;
  maxOutput.value = String(settings.maxOutput);
  renderSiteQualities();
  infoPosition.value = settings.infoPosition;
  infoCompact.checked = settings.infoCompact;
}

/** One row per site with its own quality: the quality can be changed, or the entry removed. */
function renderSiteQualities(): void {
  const entries = Object.entries(settings.siteQualities);
  $('site-qualities-empty').hidden = entries.length > 0;
  siteQualities.hidden = !entries.length;
  siteQualities.replaceChildren(
    ...entries.map(([host, q]) => {
      const row = document.createElement('tr');
      row.insertCell().textContent = host;
      const select = document.createElement('select');
      addQualityOptions(select);
      select.value = q;
      select.setAttribute('aria-label', `${t('popupQuality')} · ${host}`);
      select.addEventListener('change', () =>
        save({ siteQualities: { ...settings.siteQualities, [host]: select.value as ChosenQuality } }),
      );
      const remove = document.createElement('button');
      remove.textContent = t('optionsRemove');
      remove.setAttribute('aria-label', `${t('optionsRemove')} · ${host}`);
      remove.addEventListener('click', () => {
        const { [host]: _, ...rest } = settings.siteQualities;
        save({ siteQualities: rest });
      });
      row.insertCell().append(select);
      row.insertCell().append(remove);
      return row;
    }),
  );
}

async function save(patch: Partial<Settings>): Promise<void> {
  settings = await saveSettings(patch);
  render();
  saved.classList.add('show');
  clearTimeout(savedTimer);
  savedTimer = window.setTimeout(() => saved.classList.remove('show'), 1500);
}

/** Lines (or comma-separated entries) → valid hostnames; pasted URLs are accepted too. */
function parseList(text: string): string[] {
  const entries = text.split(/[\n,]+/).map((line) => line.trim()).filter(Boolean);
  const invalid = entries.filter((entry) => !normalizeHost(entry));
  ignored.textContent = invalid.length ? t('optionsSitesIgnored', invalid.join(', ')) : '';
  ignored.hidden = !invalid.length;
  return entries.map((entry) => normalizeHost(entry)).filter((h): h is string => !!h);
}

for (const r of radios) r.addEventListener('change', () => save({ siteMode: r.value as SiteMode }));
blocked.addEventListener('change', () => save({ blockedSites: parseList(blocked.value) }));
allowed.addEventListener('change', () => save({ allowedSites: parseList(allowed.value) }));
minScale.addEventListener('change', () => save({ minScale: Number(minScale.value) }));
sharpenNative.addEventListener('change', () => save({ sharpenNative: sharpenNative.checked }));
maxOutput.addEventListener('change', () => save({ maxOutput: Number(maxOutput.value) }));
infoPosition.addEventListener('change', () => save({ infoPosition: infoPosition.value as InfoPosition }));
infoCompact.addEventListener('change', () => save({ infoCompact: infoCompact.checked }));
$('reset').addEventListener('click', () => {
  if (confirm(t('optionsResetConfirm'))) save({ ...DEFAULT_SETTINGS });
});

// Shortcuts: the current list; the button only where Firefox can open its settings page.
await renderShortcuts($<HTMLTableElement>('shortcuts'));
if (shortcutSettingsAvailable()) {
  $('edit-shortcuts').hidden = false;
  $('shortcuts-hint').hidden = true;
  $('edit-shortcuts').addEventListener('click', openShortcutSettings);
}

onSettingsChanged((s) => {
  settings = s;
  render();
});
settings = await loadSettings();
render();
