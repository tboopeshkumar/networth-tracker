import { useEffect, type RefObject } from 'react';

// Dialogs on phones: the on-screen keyboard shrinks only the *visual* viewport,
// so a dialog sized to the screen ends up under it. While a dialog is open this
// keeps two CSS variables on <html> in step with what's actually visible:
//   --vv-h       the visible height
//   --vv-bottom  how much of the screen's bottom is covered (the keyboard)
// The .sheet styles in app.css use them to sit the dialog just above the
// keyboard, and the field being typed in is scrolled back into view whenever
// the keyboard opens or the visible area changes.

/** A touch screen: the keyboard shouldn't open by itself when a form appears. */
export const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

export function useSheet(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    if (!vv) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        root.style.setProperty('--vv-h', `${vv.height}px`);
        root.style.setProperty('--vv-bottom', `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`);
        // The field being typed in stays in sight inside the form, above the keyboard
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && ref.current?.contains(focused) && focused.matches('input, select, textarea')) {
          focused.scrollIntoView({ block: 'nearest' });
        }
      });
    };
    update();
    // A field tapped while the keyboard is already up: no resize comes, so look again once it has focus
    const dialog = ref.current;
    const onFocus = () => setTimeout(update, 50);
    dialog?.addEventListener('focusin', onFocus);
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      cancelAnimationFrame(frame);
      dialog?.removeEventListener('focusin', onFocus);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      root.style.removeProperty('--vv-h');
      root.style.removeProperty('--vv-bottom');
    };
  }, [ref]);
}
