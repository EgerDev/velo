/** Restore absence and property flags as well as values in shared-process DOM tests. */
export function installTestDom(dom: { window: { document: Document; close(): void } }) {
  const globals = {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const restore = Object.entries(globals).map(([key, value]) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
    return () => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    };
  });
  return () => {
    dom.window.close();
    for (const reset of restore) reset();
  };
}
