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
// 3. The field being typed in is brought into view by scrolling the dialog's own
//    body, and only when it's hidden. Never scrollIntoView: that also scrolls the
//    page behind.

/** A touch screen: the keyboard shouldn't open by itself when a form appears. */
export const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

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
    const apply = () => {
      if (!vv) return;
      const h = Math.round(vv.height);
      const covered = Math.max(0, Math.round(root.clientHeight - vv.height - vv.offsetTop));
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

    return () => {
      clearTimeout(settle);
      vv?.removeEventListener('resize', now);
      vv?.removeEventListener('scroll', later);
      dialog?.removeEventListener('focusin', onFocus);
      root.style.removeProperty('--vv-h');
      root.style.removeProperty('--vv-bottom');
      if (before === null) body.removeAttribute('style'); else body.setAttribute('style', before);
      window.scrollTo({ top: y, behavior: 'instant' });
    };
  }, [ref]);
}
