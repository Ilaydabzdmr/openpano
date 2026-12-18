import { useState } from 'react';

/**
 * A text control that keeps what you are typing while you are focused, so a
 * remote change to the same field cannot yank the caret away. The whole field
 * is one last-writer-wins value (rich-text merging is a later milestone).
 */
export const TextField = ({ value, onChange, onBlur, multiline, label, className }: { value: string; onChange: (v: string) => void; onBlur: () => void; multiline?: boolean; label: string; className?: string }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const props = {
    value: shown,
    'aria-label': label,
    className: `nodrag nowheel ${className ?? ''}`,
    onFocus: () => setDraft(value),
    onChange: (e: { target: { value: string } }) => {
      setDraft(e.target.value);
      onChange(e.target.value);
    },
    onBlur: () => {
      setDraft(null);
      onBlur();
    },
  };
  return multiline ? <textarea {...props} rows={4} /> : <input {...props} />;
};
