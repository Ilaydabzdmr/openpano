/** WebSocket address of a board. In dev the page (5173) talks to the Go server (8787) directly. */
export const wsUrl = (board: string, branch = 'main'): string => {
  const override = import.meta.env.VITE_WS_URL as string | undefined;
  const base = override ?? (import.meta.env.DEV ? `ws://${location.hostname}:8787/ws` : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  return `${base}?board=${encodeURIComponent(board)}${branch && branch !== 'main' ? `&branch=${encodeURIComponent(branch)}` : ''}`;
};

/** HTTP address of the server (uploads and downloads). In dev the page (5173) talks to the Go server (8787) directly. */
export const httpBase = (): string => {
  const override = import.meta.env.VITE_HTTP_URL as string | undefined;
  return override ?? (import.meta.env.DEV ? `http://${location.hostname}:8787` : '');
};
