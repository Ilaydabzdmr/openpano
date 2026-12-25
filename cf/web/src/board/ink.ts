import { createContext, useContext } from 'react';

import type { InkStroke } from '../../../shared/protocol';
import type { RemoteInk } from './hooks/useBoardSync';

// Canlı çizgiler: çizilirken başkalarına giden geçici kalem izi. Pano çizim modu 'board' yerini,
// eskiz kartı kendi hedef anahtarını kullanır.
export type InkApi = { inks: RemoteInk[]; sendInk: (scope: string, strokes: InkStroke[]) => void };

const noop: InkApi = { inks: [], sendInk: () => {} };
export const InkContext = createContext<InkApi>(noop);
export const useInk = () => useContext(InkContext);

/** Bir yerdeki başkalarının çizgileri (kişi sırasıyla). */
export const inksAt = (inks: RemoteInk[], scope: string) => inks.filter((i) => i.scope === scope);
