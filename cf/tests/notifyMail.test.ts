import { describe, expect, it } from 'vitest';

import { MAIL_PER_DAY, buildMail, bump, dayKey, underCap, validEmail } from '../shared/notifyMail';

describe('notifyMail', () => {
  it('builds a mail with an escaped summary and a board link', () => {
    const m = buildMail({ text: 'Ali <b> added 2 notes', boardId: 'abc', boardTitle: 'Plan', appUrl: 'https://x.dev/' });
    expect(m.subject).toBe('New activity on Plan');
    expect(m.text).toContain('https://x.dev/pano/abc');
    expect(m.html).toContain('Ali &lt;b&gt; added 2 notes');
    expect(m.html).not.toContain('<b>');
  });

  it('caps mails per day and resets on a new day', () => {
    const t = Date.UTC(2026, 11, 25, 10);
    let s: { day: string; n: number } | null = null;
    for (let i = 0; i < MAIL_PER_DAY; i++) {
      expect(underCap(s, t)).toBe(true);
      s = bump(s, t);
    }
    expect(underCap(s, t)).toBe(false);
    const next = t + 24 * 3600 * 1000;
    expect(underCap(s, next)).toBe(true);
    expect(bump(s, next)).toEqual({ day: dayKey(next), n: 1 });
  });

  it('accepts only plain addresses', () => {
    expect(validEmail('a@b.co')).toBe(true);
    expect(validEmail('a b@c.d')).toBe(false);
    expect(validEmail(null)).toBe(false);
    expect(validEmail('<x>@y.z')).toBe(false);
  });
});
