'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

const Ctx = createContext<{ tabBarHidden: boolean; setTabBarHidden: (hidden: boolean) => void }>({
  tabBarHidden: false,
  setTabBarHidden: () => {},
});

export function ShellProvider({ children }: { children: ReactNode }) {
  const [tabBarHidden, setTabBarHidden] = useState(false);
  return <Ctx.Provider value={{ tabBarHidden, setTabBarHidden }}>{children}</Ctx.Provider>;
}

export const useTabBarHidden = () => useContext(Ctx).tabBarHidden;

/** A screen with its own bottom action (Receive's Continue) takes the tab bar's place while it needs it. */
export function useHideTabBar(hidden: boolean) {
  const { setTabBarHidden } = useContext(Ctx);
  useEffect(() => {
    setTabBarHidden(hidden);
    return () => setTabBarHidden(false);
  }, [hidden, setTabBarHidden]);
}
