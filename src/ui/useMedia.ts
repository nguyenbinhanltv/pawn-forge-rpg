import { useCallback, useSyncExternalStore } from 'react';

/** Little room: a phone held sideways, or a small frame. Same query as "small stages" in theme.css. */
export const COMPACT = '(max-height: 560px), (max-width: 900px)';
/** Too narrow to play. */
export const UPRIGHT = '(orientation: portrait) and (max-width: 600px)';

export function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (changed: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', changed);
      return () => list.removeEventListener('change', changed);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
