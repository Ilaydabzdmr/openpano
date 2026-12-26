import { memo } from 'react';

import { colorRuns, strokePath } from '../pen';
import { fillPath } from '../strokeFill';
import type { Stroke } from '../types';

/** Tek çizgi. Renkleri karıştırılmışsa aynı eğri, renk renk parçalar hâlinde çizilir. */
export const StrokePath = memo(({ stroke: s }: { stroke: Stroke }) => {
  const common = { strokeWidth: s.size, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  if (s.fill) return <path d={fillPath(s)} fill={s.color} fillRule="evenodd" stroke={s.color} strokeWidth={s.size} strokeLinejoin="round" />;
  if (!s.colors) return <path d={strokePath(s.points)} stroke={s.color} {...common} />;
  return (
    <g>
      {colorRuns(s.points, s.colors).map((r, i) => (
        <path key={i} d={r.d} stroke={r.color} {...common} />
      ))}
    </g>
  );
});
