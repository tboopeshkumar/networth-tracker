import { useCallback, useState } from 'react';

// Hide balances: for checking the app in public or while sharing a screen.
//
// Money is formatted as plain text all over the app, so rather than thread a
// flag through every figure, this watches the page: any element whose own text
// holds an amount (₹5,000, −$120, AED 9,500) gets a data-money attribute, and
// the stylesheet blurs those while <html data-private> is set. A tap on a
// blurred figure reveals just that one (data-shown) and does nothing else.
// Elements inside [data-public] (market rates and prices) are left alone.

const KEY = 'networth.private';

/**
 * An amount of money in an element's own text: ₹ or $ before digits, AED/USD/INR
 * next to them, or the Cr and L of the charts' axes (8.5 Cr, 12 L).
 */
export const MONEY = /[₹$]\s?\d|\b(?:AED|USD|INR)\s?[−-]?\d|\d\s?(?:AED|USD|INR|Cr|L)\b/;

function stored(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

/** The text directly inside an element, not its children's. */
function ownText(el: Element): string {
  let s = '';
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) s += (n as Text).data;
  return s;
}

function markOne(el: Element) {
  const open = !el.closest('[data-public]');
  const money = open && MONEY.test(ownText(el));
  if (money) { if (!el.hasAttribute('data-money')) el.setAttribute('data-money', ''); }
  else if (el.hasAttribute('data-money')) el.removeAttribute('data-money');
  // A hover tooltip would show the exact figure: keep it aside until balances are shown again
  const title = el.getAttribute('title');
  if (open && title && MONEY.test(title)) { el.setAttribute(TITLE, title); el.removeAttribute('title'); }
}

const TITLE = 'data-money-title';

/** Puts back the tooltips set aside while balances were hidden. */
function restoreTitles() {
  for (const el of document.querySelectorAll(`[${TITLE}]`)) {
    if (!el.hasAttribute('title')) el.setAttribute('title', el.getAttribute(TITLE)!);
    el.removeAttribute(TITLE);
  }
}

/** Marks every money figure in and under `root`. */
export function markMoney(root: Element) {
  markOne(root);
  for (const el of root.querySelectorAll('*')) markOne(el);
}

let observer: MutationObserver | null = null;

/** The first tap on a hidden figure shows it, and goes no further: not a row's edit, not a fold. */
function reveal(e: MouseEvent) {
  const el = (e.target as Element | null)?.closest?.('[data-money]:not([data-shown])');
  if (!el || el.closest('[data-public]')) return;
  el.setAttribute('data-shown', '');
  e.preventDefault();
  e.stopPropagation();
}

function apply(on: boolean) {
  const root = document.documentElement;
  observer?.disconnect();
  observer = null;
  document.removeEventListener('click', reveal, true);
  for (const el of document.querySelectorAll('[data-shown]')) el.removeAttribute('data-shown');
  if (!on) { delete root.dataset.private; restoreTitles(); return; }

  root.dataset.private = '';
  markMoney(document.body);
  // Runs before the browser paints, so a new or changed figure never shows unblurred
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') { if (r.target.parentElement) markOne(r.target.parentElement); continue; }
      if (r.type === 'attributes') { if (r.target instanceof Element && r.target.hasAttribute('title')) markOne(r.target); continue; }
      if (r.target instanceof Element) markOne(r.target);
      for (const n of r.addedNodes) if (n instanceof Element) markMoney(n);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title'] });
  document.addEventListener('click', reveal, true);
}

/** Run before the app renders, so hidden balances never flash on opening. */
export function applyStoredPrivacy() { apply(stored()); }

/** Whether balances are hidden on this device, and a switch for it. Remembered across visits. */
export function usePrivacy() {
  const [hidden, setHidden] = useState(stored);
  const toggle = useCallback(() => {
    const next = !hidden;
    try { localStorage.setItem(KEY, next ? '1' : '0'); } catch { /* private browsing: lasts for this visit */ }
    apply(next);
    setHidden(next);
  }, [hidden]);
  return { hidden, toggle };
}
