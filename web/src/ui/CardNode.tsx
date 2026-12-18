import { memo, useEffect, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { CardContent, type CardData } from './CardContent';
import { Line } from './draw';

export type { CardData };

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

export const CardNode = memo(({ id, data, selected }: NodeProps) => {
  const { kind, fields } = data as CardData;
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    // brief highlight when the card first shows up
    setFresh(true);
    const t = setTimeout(() => setFresh(false), 600);
    return () => clearTimeout(t);
  }, []);

  return (
    <div className={`card ${kind} ${selected ? 'selected' : ''} ${fresh ? 'fresh' : ''}`} data-testid={`card-${id}`} data-kind={kind}>
      {kind === 'line' ? (
        <Line id={id} fields={fields} selected={!!selected} />
      ) : (
        <>
          {SIDES.map((s) => (
            <Handle key={s} id={s} type="source" position={s} className="handle" />
          ))}
          <div className="card-head">{kind}</div>
          <CardContent id={id} kind={kind} fields={fields} />
        </>
      )}
    </div>
  );
});
CardNode.displayName = 'CardNode';
