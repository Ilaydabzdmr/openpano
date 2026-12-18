import { describe, expect, it } from 'vitest';
import { blobUrl, kindOfType, uploadBlob } from './blobs';

const reply = (status: number, body: unknown): typeof fetch => async () => new Response(JSON.stringify(body), { status });

describe('blobs', () => {
  it('picks the card kind from the file type', () => {
    expect(kindOfType('image/png')).toBe('image');
    expect(kindOfType('audio/mpeg')).toBe('audio');
    expect(kindOfType('video/mp4')).toBe('video');
    expect(kindOfType('application/pdf')).toBe('file');
    expect(kindOfType('')).toBe('file');
  });

  it('builds the download address', () => {
    expect(blobUrl('http://h:1', 'my board', 'ab')).toBe('http://h:1/api/blobs/ab?board=my%20board');
  });

  it('returns the hash the server answers with', async () => {
    const up = await uploadBlob('', 'b', new Blob(['x'], { type: 'text/plain' }), reply(201, { hash: 'h1', size: 1, fresh: true }));
    expect(up).toEqual({ hash: 'h1', size: 1, fresh: true });
  });

  it('sends the file type and the board', async () => {
    let seen: { url: string; type: string | null } | null = null;
    const f: typeof fetch = async (url, init) => {
      seen = { url: String(url), type: new Headers(init?.headers).get('Content-Type') };
      return new Response(JSON.stringify({ hash: 'h', size: 1, fresh: false }), { status: 200 });
    };
    await uploadBlob('', 'b1', new Blob(['x'], { type: 'image/png' }), f);
    expect(seen).toEqual({ url: '/api/blobs?board=b1', type: 'image/png' });
  });

  it('shows the reason when the server refuses', async () => {
    await expect(uploadBlob('', 'b', new Blob(['x']), reply(413, { error: 'too large (limit 5 bytes)' }))).rejects.toThrow('too large');
    await expect(uploadBlob('', 'b', new Blob(['x']), reply(500, 'nope'))).rejects.toThrow('upload failed');
  });
});
