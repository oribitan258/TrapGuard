// Seconds left until `onEnd`. Runs only while the page is in view, so that nothing is decided before the card could be
// seen, and not while `paused`.
import { useEffect, useState } from 'react';

export function useCountdown(seconds: number, paused: boolean, onEnd: () => void): number {
  const [left, setLeft] = useState(seconds);
  const [inView, setInView] = useState(() => document.visibilityState === 'visible');

  useEffect(() => {
    const changed = (): void => setInView(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', changed);
    changed(); // it may have changed since the first render
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);

  useEffect(() => {
    if (paused || !inView) return;
    if (left <= 0) { onEnd(); return; }
    const id = window.setInterval(() => setLeft((n) => n - 1), 1000);
    return () => window.clearInterval(id);
  }, [left, paused, inView, onEnd]);

  return left;
}
