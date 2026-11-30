import { useCallback, useRef } from 'react';

// React detaches the previous selection before attaching the next one, including
// when the router replaces the filter buttons. Only the decorative marker moves.
export function useSelectionMarker(axis: 'horizontal' | 'vertical') {
  const previous = useRef<DOMRect | null>(null);
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      const current = element.getBoundingClientRect();
      if (previous.current && current.width && current.height) {
        const horizontal = axis === 'horizontal';
        const distance = horizontal
          ? previous.current.left - current.left
          : previous.current.top - current.top;
        const limit = horizontal ? 150 : 48;
        const offset = Math.max(-limit, Math.min(limit, distance));
        element.style.setProperty(
          '--marker-from',
          horizontal ? 'translateX(' + offset + 'px)' : 'translateY(' + offset + 'px)',
        );
      }
      return () => {
        previous.current = element.isConnected ? element.getBoundingClientRect() : current;
        element.style.removeProperty('--marker-from');
      };
    },
    [axis],
  );
}
