import { useCallback, useState } from 'react';

// Hide balances: for checking the app in public or while sharing a screen.
//
// Money is formatted as plain text all over the app, so rather than thread a
// flag through every figure, this watches the page: any element whose own text
// holds an amount (₹5,000, −$120, AED 9,500) is marked data-money, and the
// amount in its text is swapped for dots (₹•••••, AED •••••), the currency
// kept. The dots are always the same length, so a figure's width doesn't give
// its size away. The real text is kept aside: a tap on a hidden figure puts
// back just that one (data-shown) and does nothing else, and switching hiding
// off puts back all of them. When the app redraws a figure while it's hidden,
// the new text is hidden too, before the browser paints it.
// Elements inside [data-public] (market rates and prices) are left alone.

const KEY = 'networth.private';
const DOTS = '•••••';

/**
 * An amount of money in an element's own text: ₹ or $ before digits, AED/USD/INR
 * next to them, or the Cr, L and K of the charts' axes (8.5 Cr, 12 L, 50K).
 */
export const MONEY = /[₹$]\s?\d|\b(?:AED|USD|INR)\s?[−-]?\d|\d\s?(?:AED|USD|INR|Cr|L|K|M)\b/;

const NUMBER = String.raw`\d[\d,.]*`;
const BARE = new RegExp(String.raw`^(\s*[−+-]?)${NUMBER}(\s*)$`);
const CURRENCY_BEFORE = /(?:[₹$]|AED|USD|INR)\s*$/;
const UNIT_AFTER = /^\s*(?:AED|USD|INR|Cr|L|K)\b/;

/**
 * The text with every amount swapped for dots, signs and currency kept:
 * ₹8.10 Cr → ₹•••••, AED −40 → AED −•••••, 12 L → •••••. `before` and `after`
 * are the neighbouring text, for a number printed apart from its currency
 * (AED {amount} in JSX makes two pieces of text).
 */
export function maskText(s: string, before = '', after = ''): string {
  if (BARE.test(s) && (CURRENCY_BEFORE.test(before) || UNIT_AFTER.test(after))) return s.replace(BARE, `$1${DOTS}$2`);
  return s
    .replace(new RegExp(String.raw`([₹$])\s?${NUMBER}(?:\s?(?:Cr|L)\b)?`, 'g'), `$1${DOTS}`)
    .replace(new RegExp(String.raw`\b(AED|USD|INR)(\s?)([−-]?)${NUMBER}(?:\s?[MK]\b)?`, 'g'), `$1$2$3${DOTS}`)
    .replace(new RegExp(String.raw`${NUMBER}(\s?)(AED|USD|INR)\b`, 'g'), `${DOTS}$1$2`)
    .replace(new RegExp(String.raw`${NUMBER}\s?(?:Cr|L|K|M)\b`, 'g'), DOTS);
}

function stored(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

/** Text swapped for dots: what it really says, and the dots it shows. */
const masked = new WeakMap<Text, { real: string; dots: string }>();

/** What a piece of text really says, dots or not. */
function real(t: Text): string {
  const m = masked.get(t);
  return m && t.data === m.dots ? m.real : t.data;
}

const texts = (el: Element) => [...el.childNodes].filter((n): n is Text => n.nodeType === Node.TEXT_NODE);

function hide(el: Element) {
  const ts = texts(el);
  ts.forEach((t, i) => {
    const m = masked.get(t);
    if (m && t.data === m.dots) return; // already dots: our own write coming back
    const text = t.data;
    const dots = maskText(text, ts[i - 1] ? real(ts[i - 1]) : '', ts[i + 1] ? real(ts[i + 1]) : '');
    if (dots === text) { masked.delete(t); return; }
    masked.set(t, { real: text, dots });
    t.data = dots;
  });
}

function show(el: Element) {
  for (const t of texts(el)) {
    const m = masked.get(t);
    if (m && t.data === m.dots) t.data = m.real;
    masked.delete(t);
  }
}

const TITLE = 'data-money-title';

function markOne(el: Element) {
  const open = !el.closest('[data-public]');
  if (open && MONEY.test(texts(el).map(real).join(''))) {
    if (!el.hasAttribute('data-money')) el.setAttribute('data-money', '');
    if (el.hasAttribute('data-shown')) show(el); else hide(el);
  } else if (el.hasAttribute('data-money')) {
    show(el);
    el.removeAttribute('data-money');
  }
  // A hover tooltip would show the exact figure: keep it aside until balances are shown again
  const title = el.getAttribute('title');
  if (open && title && MONEY.test(title)) { el.setAttribute(TITLE, title); el.removeAttribute('title'); }
}

/** Puts back the tooltips set aside while balances were hidden. */
function restoreTitles() {
  for (const el of document.querySelectorAll(`[${TITLE}]`)) {
    if (!el.hasAttribute('title')) el.setAttribute('title', el.getAttribute(TITLE)!);
    el.removeAttribute(TITLE);
  }
}

/** Hides every money figure in and under `root`. */
function markMoney(root: Element) {
  markOne(root);
  for (const el of root.querySelectorAll('*')) markOne(el);
}

let observer: MutationObserver | null = null;

/** The first tap on a hidden figure shows it, and goes no further: not a row's edit, not a fold. */
function reveal(e: MouseEvent) {
  const el = (e.target as Element | null)?.closest?.('[data-money]:not([data-shown])');
  if (!el || el.closest('[data-public]')) return;
  el.setAttribute('data-shown', '');
  show(el);
  e.preventDefault();
  e.stopPropagation();
}

function apply(on: boolean) {
  const root = document.documentElement;
  observer?.disconnect();
  observer = null;
  document.removeEventListener('click', reveal, true);
  for (const el of document.querySelectorAll('[data-shown]')) el.removeAttribute('data-shown');
  if (!on) {
    delete root.dataset.private;
    for (const el of document.querySelectorAll('[data-money]')) show(el);
    restoreTitles();
    return;
  }

  root.dataset.private = '';
  markMoney(document.body);
  // Runs before the browser paints, so a new or changed figure never shows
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
