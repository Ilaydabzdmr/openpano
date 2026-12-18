import { createContext, useContext } from 'react';
import type { BoardClient } from '../sync/client';

export const ClientContext = createContext<BoardClient | null>(null);

export const useClient = (): BoardClient => {
  const c = useContext(ClientContext);
  if (!c) throw new Error('no board client');
  return c;
};

const COLORS = ['#1a73e8', '#d93025', '#188038', '#e37400', '#9334e6', '#007b83', '#b06000', '#c2185b'];

/** The same person always gets the same colour. */
export const colorFor = (id: string): string => {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length];
};

/** Id of the board being shown (files are stored per board). */
export const BoardIdContext = createContext<string>('');
export const useBoardId = (): string => useContext(BoardIdContext);
