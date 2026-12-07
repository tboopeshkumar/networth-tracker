import { useEffect, type RefObject } from 'react';

// Dialogs on phones. Three things keep them steady while typing:
//
// 1. The page behind is pinned in place (body fixed at its scroll position, put
//    back on close). iOS otherwise scrolls the page to reach a focused field,
//    even with overflow hidden.
// 2. The on-screen keyboard shrinks only the *visual* viewport, so a dialog sized
//    to the screen ends up under it. Two CSS variables on <html> follow what's
//    actually visible, and the .sheet styles in app.css sit the dialog on top of
//    the keyboard:
//      --vv-h       the visible height
//      --vv-bottom  how much of the screen's bottom is covered (the keyboard)
//    The keyboard opening or closing applies at once; iOS's own panning while
//    focus moves is waited out, then followed in one step, rather than chased
//    frame by frame (which made the dialog jump).
//    While typing, moving from field to field swaps the text keyboard for the
//    shorter number pad and back: the sheet keeps its smallest size until the
//    keyboard goes away, rather than bobbing with it.
// 3. The field being typed in is brought into view by scrolling the dialog's own
//    body, and only when it's hidden. Never scrollIntoView: that also scrolls the
//    page behind.
// 4. iOS: Safari pans the whole screen to centre a tapped field, and lets the
//    screen be dragged about while the keyboard is up. A tap on a text field is
//    focused by hand with the field moved out of the way for that instant, so
//    Safari has nothing to pan to (the approach React Aria uses); a drag only
//    goes through where something can scroll, and not past its ends.

/** A touch screen: the keyboard shouldn't open by itself when a form appears. */
export const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** A field that brings up the keyboard (not a picker: dates and dropdowns are left to Safari). */
const typed = (el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement
  || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'date', 'datetime-local', 'month', 'time', 'range', 'color', 'file', 'button', 'submit'].includes(el.type));

const inField = () => !!document.activeElement?.matches('input, select, textarea');

/** The nearest element between `el` and `stop` that can scroll vertically. */
function scrollerOf(el: Element | null, stop: Element | null): HTMLElement | null {
  for (let n = el; n && n !== stop?.parentElement; n = n.parentElement) {
    if (n instanceof HTMLElement && n.scrollHeight > n.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
  }
  return null;
}

/** Scrolls the dialog's body, if needed, so the focused field and its label clear its edges and the pinned buttons. */
function reveal(dialog: HTMLElement) {
  const focused = document.activeElement;
  const body = dialog.querySelector<HTMLElement>('.sheet-body');
  if (!body || !(focused instanceof HTMLElement) || !body.contains(focused) || !focused.matches('input, select, textarea')) return;
  const target = (focused.closest('label') ?? focused).getBoundingClientRect();
  const box = body.getBoundingClientRect();
  const pinned = body.querySelector('.sheet-actions')?.getBoundingClientRect().height ?? 0;
  const pad = 8;
  if (target.top < box.top + pad) body.scrollTop -= box.top + pad - target.top;
  else if (target.bottom > box.bottom - pinned - pad) body.scrollTop += Math.min(target.bottom - (box.bottom - pinned - pad), target.top - box.top - pad);
}

export function useSheet(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const dialog = ref.current;
    const root = document.documentElement;
    const body = document.body;

    // 1. Pin the page where it is
    const y = window.scrollY;
    const before = body.getAttribute('style');
    Object.assign(body.style, { position: 'fixed', top: `-${y}px`, left: '0', right: '0', width: '100%' });

    // 2. Follow the visible area
    const vv = window.visualViewport;
    let last = '';
    let held = { h: Infinity, covered: 0 };
    const apply = () => {
      if (!vv) return;
      let h = Math.round(vv.height);
      let covered = Math.max(0, Math.round(root.clientHeight - vv.height - vv.offsetTop));
      // Still typing: keep to the smallest the sheet has been, so a shorter keyboard doesn't bob it down and up
      if (inField()) {
        held = { h: Math.min(held.h, h), covered: Math.max(held.covered, covered) };
        ({ h, covered } = held);
      } else {
        held = { h, covered };
      }
      const key = `${h}/${covered}`;
      if (key !== last) {
        last = key;
        root.style.setProperty('--vv-h', `${h}px`);
        root.style.setProperty('--vv-bottom', `${covered}px`);
      }
      if (dialog) reveal(dialog);
    };
    let settle = 0;
    const later = () => { clearTimeout(settle); settle = window.setTimeout(apply, 150); };
    const now = () => { clearTimeout(settle); apply(); later(); };
    apply();
    vv?.addEventListener('resize', now);
    vv?.addEventListener('scroll', later);

    // 3. A field tapped while the keyboard is already up: no resize comes
    const onFocus = () => window.setTimeout(() => dialog && reveal(dialog), 80);
    dialog?.addEventListener('focusin', onFocus);
    // Leaving the fields (keyboard closing): let the sheet take the room back
    const onBlur = () => window.setTimeout(() => { if (!inField()) apply(); }, 50);
    dialog?.addEventListener('focusout', onBlur);

    // 4. iOS: no panning to a tapped field, no dragging the screen about
    const touch = isTouch();
    let startY = 0;
    let startX = 0;
    let scroller: HTMLElement | null = null;
    const onTouchStart = (e: TouchEvent) => {
      scroller = scrollerOf(e.target as Element, dialog);
      startY = e.touches[0]?.clientY ?? 0;
      startX = e.touches[0]?.clientX ?? 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return; // pinch-zoom stays
      const dy = e.touches[0].clientY - startY;
      const dx = e.touches[0].clientX - startX;
      if (Math.abs(dx) > Math.abs(dy)) return; // sideways: a wide review table scrolls across
      startY = e.touches[0].clientY;
      if (!scroller) { e.preventDefault(); return; }
      const atTop = scroller.scrollTop <= 0;
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
      if ((atTop && dy > 0) || (atEnd && dy < 0)) e.preventDefault();
    };
    const onTouchEnd = (e: TouchEvent) => {
      const t = e.target;
      if (!typed(t) || t === document.activeElement || !dialog?.contains(t) || t.disabled || t.readOnly) return;
      e.preventDefault();
      t.style.transform = 'translateY(-2000px)';
      t.focus({ preventScroll: true });
      requestAnimationFrame(() => { t.style.transform = ''; });
    };
    if (touch) {
      document.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
      document.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
      if (isIOS()) document.addEventListener('touchend', onTouchEnd, { passive: false, capture: true });
    }

    return () => {
      clearTimeout(settle);
      vv?.removeEventListener('resize', now);
      vv?.removeEventListener('scroll', later);
      dialog?.removeEventListener('focusin', onFocus);
      dialog?.removeEventListener('focusout', onBlur);
      document.removeEventListener('touchstart', onTouchStart, { capture: true });
      document.removeEventListener('touchmove', onTouchMove, { capture: true });
      document.removeEventListener('touchend', onTouchEnd, { capture: true });
      root.style.removeProperty('--vv-h');
      root.style.removeProperty('--vv-bottom');
      if (before === null) body.removeAttribute('style'); else body.setAttribute('style', before);
      window.scrollTo({ top: y, behavior: 'instant' });
    };
  }, [ref]);
}
