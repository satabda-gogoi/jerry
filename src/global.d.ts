export {};

declare global {
  interface Window {
    jerryDesktop?: {
      isDesktop: boolean;
      openOAuth: (authUrl: string) => Promise<{ opened: boolean }>;
      setTheme?: (mode: 'system' | 'light' | 'dark') => Promise<{ ok: boolean }>;
      onOAuthComplete: (
        callback: (payload: { type: string; message?: string }) => void,
      ) => () => void;
    };
  }
}
