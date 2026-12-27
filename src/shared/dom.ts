import { QUALITIES } from '../core/modes';
import { QUALITY_KEYS } from './schema';
import { t } from './i18n';

/** Element by id, typed by the caller; the pages own their markup, so the element exists. */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** Fills a quality menu (popup, options) with the qualities and their localized names. */
export function addQualityOptions(select: HTMLSelectElement): void {
  for (const q of QUALITIES) select.add(new Option(t(QUALITY_KEYS[q].label), q));
}
