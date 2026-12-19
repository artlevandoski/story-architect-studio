import { createContext, useCallback, useContext, useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';

interface Route { path: string; search: URLSearchParams; navigate: (to: string, opts?: { replace?: boolean }) => void }
const RouterCtx = createContext<Route | null>(null);

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState(() => ({ path: location.pathname, search: location.search }));
  useEffect(() => {
    const onPop = () => setLoc({ path: location.pathname, search: location.search });
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((to: string, opts?: { replace?: boolean }) => {
    if (opts?.replace) history.replaceState(null, '', to);
    else history.pushState(null, '', to);
    setLoc({ path: location.pathname, search: location.search });
    if (!opts?.replace) scrollTo(0, 0);
  }, []);
  return (
    <RouterCtx.Provider value={{ path: loc.path, search: new URLSearchParams(loc.search), navigate }}>
      {children}
    </RouterCtx.Provider>
  );
}

export function useRoute(): Route {
  const r = useContext(RouterCtx);
  if (!r) throw new Error('RouterProvider missing');
  return r;
}

/** An ordinary link (keeps open-in-new-tab and keyboard behavior) with client-side navigation. */
export function Link({ to, children, ...rest }: { to: string; children: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { navigate } = useRoute();
  return (
    <a
      href={to}
      {...rest}
      onClick={(e) => {
        rest.onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}
