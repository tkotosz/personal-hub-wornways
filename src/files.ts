// The hub's files service (personal-hub's contract/files.md): this service reads the shared
// activities/ folder and keeps its videos in its own folder, wornways/. Bytes over HTTP, with
// this service's token; restoring a deleted file through files' GraphQL.
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type StoredFile = {
  id: string;
  path: string;
  size: number;
  mediaType: string;
  sha256: string;
  createdAt: string;
  updatedAt: string;
};

export class FilesError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface Files {
  /** Every file under the folder (all levels). */
  list(folder: string): AsyncIterable<StoredFile>;
  /** Copies the file into `destination` (a local path). */
  download(path: string, destination: string): Promise<void>;
  /** Stores the local file at `path` (created or replaced). */
  upload(source: string, path: string, mediaType: string): Promise<StoredFile>;
  /** Soft delete (restorable for 30 days). A file already gone is fine. */
  remove(path: string): Promise<void>;
  /** Undoes a delete. */
  restore(id: string): Promise<void>;
  /** Whether the service answers. */
  reachable(): Promise<boolean>;
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

export class HttpFiles implements Files {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(baseUrl: string, token: string, fetchFn: typeof fetch = fetch) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.fetchFn = fetchFn;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, ...extra };
  }

  private async fail(response: Response, what: string): Promise<never> {
    let message = `${response.status}`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      message = `${response.status} ${body.error ?? ''}: ${body.message ?? ''}`;
    } catch {
      /* no JSON body */
    }
    throw new FilesError(`files: ${what} failed (${message})`, response.status);
  }

  async *list(folder: string): AsyncIterable<StoredFile> {
    let after: string | null = null;
    do {
      const query = new URLSearchParams({ deep: 'true', limit: '1000', ...(after ? { after } : {}) });
      const response = await this.fetchFn(`${this.baseUrl}/list/${encodePath(folder)}?${query}`, {
        headers: this.headers(),
      });
      if (response.status === 404) return; // no such folder yet
      if (!response.ok) await this.fail(response, `listing ${folder}`);
      const page = (await response.json()) as {
        items: Array<StoredFile & { type: string }>;
        next: string | null;
      };
      for (const item of page.items) if (item.type === 'file') yield item;
      after = page.next;
    } while (after);
  }

  async download(path: string, destination: string): Promise<void> {
    const response = await this.fetchFn(`${this.baseUrl}/files/${encodePath(path)}`, {
      headers: this.headers(),
    });
    if (!response.ok || !response.body) await this.fail(response, `reading ${path}`);
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(destination));
  }

  async upload(source: string, path: string, mediaType: string): Promise<StoredFile> {
    const size = (await stat(source)).size;
    const response = await this.fetchFn(`${this.baseUrl}/files/${encodePath(path)}`, {
      method: 'PUT',
      headers: this.headers({ 'content-type': mediaType, 'content-length': String(size) }),
      body: Readable.toWeb(createReadStream(source)) as never,
      duplex: 'half',
    } as RequestInit);
    if (!response.ok) await this.fail(response, `writing ${path}`);
    return (await response.json()) as StoredFile;
  }

  async remove(path: string): Promise<void> {
    const response = await this.fetchFn(`${this.baseUrl}/files/${encodePath(path)}`, {
      method: 'DELETE',
      headers: this.headers(),
    });
    if (!response.ok && response.status !== 404) await this.fail(response, `deleting ${path}`);
  }

  async restore(id: string): Promise<void> {
    const response = await this.fetchFn(`${this.baseUrl}/graphql/admin`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({
        query: 'mutation ($id: ID!) { restoreFile(id: $id) { userErrors { code message } } }',
        variables: { id },
      }),
    });
    if (!response.ok) await this.fail(response, `restoring ${id}`);
    const body = (await response.json()) as {
      errors?: Array<{ message: string }>;
      data?: { restoreFile: { userErrors: Array<{ code: string; message: string }> } };
    };
    const problem = body.errors?.[0]?.message ?? body.data?.restoreFile.userErrors[0]?.message;
    if (problem) throw new FilesError(`files: restoring ${id} failed (${problem})`, 409);
  }

  async reachable(): Promise<boolean> {
    try {
      return (await this.fetchFn(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3000) })).ok;
    } catch {
      return false;
    }
  }
}
