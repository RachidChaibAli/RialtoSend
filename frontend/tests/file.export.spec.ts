import { describe, it, expect, vi } from 'vitest';
import { copyToTarget, downloadRetentionMs, sanitizeFileName, uniqueFileName } from '../src/services/fileExport';

const MINUTE = 60 * 1000;

describe('File export (FE-EXP)', () => {
  it('FE-EXP-01: keeps a download in OPFS for max(10 min, size / 20 MB/s)', () => {
    expect(downloadRetentionMs(100 * 1024 ** 2)).toBe(10 * MINUTE);
    const fortyGiB = downloadRetentionMs(40 * 1024 ** 3);
    expect(fortyGiB / MINUTE).toBeCloseTo(34.1, 1);
  });

  it('FE-EXP-02: sanitizes names so they never become paths', () => {
    expect(sanitizeFileName('../a/b.txt')).toBe('_a_b.txt');
    expect(sanitizeFileName('a\\b:c*?"<>|.txt')).toBe('a_b_c______.txt');
    expect(sanitizeFileName('bad\u0000name\u001f.bin')).toBe('bad_name_.bin');
    expect(sanitizeFileName('..')).toBe('file');
    expect(sanitizeFileName('  report.pdf. ')).toBe('report.pdf');
    expect(sanitizeFileName('')).toBe('file');
  });

  it('FE-EXP-03: caps long names and keeps the extension', () => {
    const safe = sanitizeFileName(`${'x'.repeat(300)}.mp4`);
    expect(safe.length).toBe(200);
    expect(safe.endsWith('.mp4')).toBe(true);
  });

  it('FE-EXP-04: adds a numeric suffix while the name is taken', async () => {
    const taken = new Set(['photo.jpg', 'photo (1).jpg']);
    const name = await uniqueFileName('photo.jpg', async (candidate) => taken.has(candidate));
    expect(name).toBe('photo (2).jpg');
    expect(await uniqueFileName('free.jpg', async () => false)).toBe('free.jpg');
  });

  it('FE-EXP-05: copies into a folder under a new name when the name exists', async () => {
    const written: string[] = [];
    const created = { createWritable: vi.fn(async () => new WritableStream({ write: (chunk) => void written.push(String(chunk)) })) };
    const folder = {
      getFileHandle: vi.fn(async (name: string, options?: { create?: boolean }) => {
        if (options?.create) return created;
        if (name === 'a.txt') return {};
        throw new DOMException('Not found', 'NotFoundError');
      }),
    };
    const file = { stream: () => new ReadableStream({ start: (c) => { c.enqueue('data'); c.close(); } }) } as unknown as File;

    await copyToTarget(file, 'a.txt', { kind: 'folder', handle: folder as unknown as FileSystemDirectoryHandle });

    expect(folder.getFileHandle).toHaveBeenCalledWith('a (1).txt', { create: true });
    expect(written).toEqual(['data']);
  });
});
