// Stand-ins for the platform's services in tests: files in a local folder, shares that only
// remember what they were asked.
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Files, StoredFile } from '../src/files.ts';
import type { ActivityDirectory } from '../src/library.ts';
import type { Shares } from '../src/shares.ts';

export class LocalFiles implements Files {
  readonly stored = new Map<string, StoredFile & { deleted: boolean }>();
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** Puts a file in place as another service would (the activities service, for example). */
  async put(filePath: string, contents: string | Uint8Array): Promise<StoredFile> {
    const local = path.join(this.root, filePath);
    await mkdir(path.dirname(local), { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(local, contents);
    return this.record(filePath);
  }

  private async record(filePath: string): Promise<StoredFile> {
    const local = path.join(this.root, filePath);
    const bytes = await readFile(local);
    const now = new Date().toISOString();
    const file = {
      id: this.stored.get(filePath)?.id ?? randomUUID(),
      path: filePath,
      size: (await stat(local)).size,
      mediaType: 'application/octet-stream',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };
    this.stored.set(filePath, file);
    return file;
  }

  async *list(folder: string): AsyncIterable<StoredFile> {
    for (const file of this.stored.values())
      if (!file.deleted && file.path.startsWith(`${folder}/`)) yield file;
  }

  async download(filePath: string, destination: string): Promise<void> {
    const file = this.stored.get(filePath);
    if (!file || file.deleted) throw new Error(`no file ${filePath}`);
    await copyFile(path.join(this.root, filePath), destination);
  }

  async upload(source: string, filePath: string, mediaType: string): Promise<StoredFile> {
    const local = path.join(this.root, filePath);
    await mkdir(path.dirname(local), { recursive: true });
    await copyFile(source, local);
    const file = await this.record(filePath);
    file.mediaType = mediaType;
    return file;
  }

  async remove(filePath: string): Promise<void> {
    const file = this.stored.get(filePath);
    if (file) file.deleted = true;
  }

  async restore(id: string): Promise<void> {
    const file = [...this.stored.values()].find((f) => f.id === id);
    if (!file) throw new Error(`no file ${id}`);
    file.deleted = false;
  }

  /** As another service deleting a file. */
  async drop(filePath: string): Promise<void> {
    this.stored.delete(filePath);
    await rm(path.join(this.root, filePath), { force: true });
  }

  async reachable(): Promise<boolean> {
    return true;
  }
}

export class RememberingShares implements Shares {
  readonly made: { fileId: string; expiresInDays: number | null }[] = [];

  async create(fileId: string, expiresInDays: number | null): Promise<string> {
    this.made.push({ fileId, expiresInDays });
    return `https://share.example.test/${'x'.repeat(22)}`;
  }
}

export class ListedActivities implements ActivityDirectory {
  readonly activities: { id: string; filePath: string | null }[] = [];

  async *all() {
    yield* this.activities;
  }
}
