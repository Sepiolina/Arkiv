import React, { createContext, useContext, useEffect, useRef } from "react";

const PageActiveContext = createContext(true);

/** False while this page (or tab) is kept open in the background. */
export const usePageActive = () => useContext(PageActiveContext);

/** Runs when the user comes back to a page that was kept open. Not on first open. */
export const usePageShown = (fn: () => void) => {
  const active = usePageActive();
  const ref = useRef(fn);
  ref.current = fn;
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) ref.current();
    wasActive.current = active;
  }, [active]);
};

const HIDDEN: React.CSSProperties = { visibility: "hidden", contentVisibility: "hidden", pointerEvents: "none" };

/**
 * Keeps a page as the user left it (scroll, filters, choices) while another is
 * on screen, so going back is instant. Hidden with `visibility`, not `display`:
 * lists keep their size and scroll and need no second layout when shown.
 * The parent must be `relative`.
 */
export const KeepAlive: React.FC<{ active: boolean; children: React.ReactNode }> = ({ active, children }) => {
  const shown = useContext(PageActiveContext) && active;
  return (
    <PageActiveContext.Provider value={shown}>
      <div
        className={`absolute inset-0 flex flex-col min-h-0 min-w-0 overflow-hidden ${active ? "page-enter" : ""}`}
        style={active ? undefined : HIDDEN}
        inert={!active}
        data-page-hidden={active ? undefined : ""}
      >
        {children}
      </div>
    </PageActiveContext.Provider>
  );
};
