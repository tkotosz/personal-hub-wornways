// The files client against a small stand-in speaking the files service's HTTP API
// (personal-hub's contract/files.md).
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpFiles } from '../src/files.ts';

let server: Server;
let base = '';
const seen: { method: string; url: string; auth: string | undefined; type?: string; body?: string }[] = [];

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    seen.push({
      method: request.method!,
      url: request.url!,
      auth: request.headers.authorization,
      type: request.headers['content-type'],
      body,
    });
    const url = new URL(request.url!, 'http://files');
    if (request.headers.authorization !== 'Bearer wornways.sig') return void response.writeHead(401).end();
    if (url.pathname === '/list/activities' && !url.searchParams.get('after'))
      return void response.end(
        JSON.stringify({
          items: [
            { type: 'file', path: 'activities/a b.fit', sha256: '1' },
            { type: 'directory', path: 'activities/2026' },
          ],
          next: 'p2',
        }),
      );
    if (url.pathname === '/list/activities')
      return void response.end(
        JSON.stringify({ items: [{ type: 'file', path: 'activities/2026/c.fit', sha256: '2' }], next: null }),
      );
    if (url.pathname === '/files/activities/a%20b.fit' && request.method === 'GET')
      return void response.end('FIT bytes');
    if (url.pathname === '/files/wornways/videos/v.mp4' && request.method === 'PUT')
      return void response
        .writeHead(201)
        .end(JSON.stringify({ id: 'f1', path: 'wornways/videos/v.mp4', size: body.length }));
    if (url.pathname === '/files/wornways/videos/gone.mp4' && request.method === 'DELETE')
      return void response.writeHead(404).end();
    if (url.pathname === '/graphql/admin')
      return void response.end(
        JSON.stringify({
          data: { restoreFile: { userErrors: [{ code: 'TAKEN', message: 'the path is taken' }] } },
        }),
      );
    response
      .writeHead(404, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: 'not_found', message: 'no such file' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('the files client', () => {
  const files = () => new HttpFiles(base, 'wornways.sig');

  it('lists a folder deep, page by page, files only', async () => {
    const listed = [];
    for await (const file of files().list('activities')) listed.push(file.path);
    expect(listed).toEqual(['activities/a b.fit', 'activities/2026/c.fit']);
    expect(seen.find((s) => s.url.startsWith('/list'))?.url).toBe('/list/activities?deep=true&limit=1000');
  });

  it('downloads to a local file and uploads one, with the token', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'files-'));
    await files().download('activities/a b.fit', path.join(dir, 'a.fit'));
    expect(await readFile(path.join(dir, 'a.fit'), 'utf8')).toBe('FIT bytes');

    await writeFile(path.join(dir, 'v.mp4'), 'video bytes');
    expect(await files().upload(path.join(dir, 'v.mp4'), 'wornways/videos/v.mp4', 'video/mp4')).toMatchObject(
      { id: 'f1' },
    );
    expect(seen.at(-1)).toMatchObject({
      method: 'PUT',
      auth: 'Bearer wornways.sig',
      type: 'video/mp4',
      body: 'video bytes',
    });
  });

  it('says what went wrong; a file already gone is deleted', async () => {
    await expect(files().download('activities/none.fit', '/tmp/x')).rejects.toThrow(
      '404 not_found: no such file',
    );
    await expect(files().remove('wornways/videos/gone.mp4')).resolves.toBeUndefined();
    await expect(files().restore('f1')).rejects.toThrow('the path is taken');
    await expect(
      new HttpFiles(base, 'nobody.x').download('activities/a b.fit', '/tmp/x'),
    ).rejects.toMatchObject({ status: 401 });
  });
});
