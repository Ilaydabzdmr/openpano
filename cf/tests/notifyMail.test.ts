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

  it('links a suggestion mail straight to its branch and names the author', () => {
    const m = buildMail({ text: 'suggested changes: New plan', actorName: 'Ali', branch: 's-a b&c', boardId: 'abc', boardTitle: 'Plan\r\nBcc: x', appUrl: 'https://x.dev' });
    const url = 'https://x.dev/pano/abc?dal=s-a%20b%26c';
    expect(m.subject).toBe('Suggestion on Plan Bcc: x');
    expect(m.text).toContain('Ali suggested changes: New plan');
    expect(m.text).toContain(`View suggestion: ${url}`);
    expect(m.html).toContain(`href="${url}"`);
    expect(m.html).toContain(`>${url}</p>`);
    // Logo herkese aynı adres: alıcıya özel parametre (izleme) taşımaz.
    expect(m.html.match(/<img[^>]*src="([^"]*)"/g)).toHaveLength(1);
    expect(m.html).toContain('src="https://x.dev/mail-logo.png"');
  });

  it('does not repeat the name when the summary already starts with it', () => {
    const m = buildMail({ text: 'Ali added 2 notes', actorName: 'Ali', boardId: 'abc', boardTitle: 'Plan', appUrl: 'https://x.dev' });
    expect(m.text.startsWith('Ali added 2 notes')).toBe(true);
    expect(m.html).toContain('Open board');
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
