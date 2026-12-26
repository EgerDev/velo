import { useCallback, useLayoutEffect, useRef } from "react";

/** Read the latest committed handler without replaying a one-shot effect on each render. */
export function useEffectAction<Args extends unknown[]>(action: (...args: Args) => void) {
  const latest = useRef(action);
  useLayoutEffect(() => {
    latest.current = action;
  }, [action]);
  return useCallback((...args: Args) => latest.current(...args), []);
}
