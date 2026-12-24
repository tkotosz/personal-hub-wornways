// The Wornways CLI in this image (built from its public repository at a pinned release):
// - its engine's settings table checks render settings and lists them for the admin app;
// - its library (in the cache volume) holds the activities the renders read;
// - `wornways render` makes the video, in a terminal (`script`), so it prints its progress.
// The engine and the library are loaded from the built CLI (packages/engine/dist,
// apps/cli/dist): the release is pinned, so these modules do not change under the service.
import { spawn } from 'node:child_process';
import path from 'node:path';

export type SettingDefinition = {
  name: string;
  group: string;
  help: string;
  default: string | boolean | null;
  automatic?: string;
  kind: { type: string; choices?: readonly string[]; unit?: string };
};

type Engine = {
  SETTINGS: readonly SettingDefinition[];
  GROUP_LABELS: Record<string, string>;
  parseSettings(input: Record<string, string | boolean | readonly string[] | undefined>): unknown;
  SettingsError: new (...args: never[]) => Error & { setting: string };
  /** Wornways' name for one of Garmin's sports; undefined for one it does not know. */
  garminSport(name: string): string | undefined;
};

export type ImportedTrack = { id: string; name: string; sport: string };
type ImportResult = {
  activities: ImportedTrack[];
  duplicates: number;
  withoutGps: string[];
  unreadable: { file: string; reason: string }[];
};
export interface CliLibrary {
  readonly size: number;
  has(id: string): boolean;
  get(id: string): ImportedTrack | undefined;
  all(): ImportedTrack[];
  /** Stores the activities, replacing ones with the same id. */
  put(activities: ImportedTrack[]): Promise<void>;
  add(
    files: unknown[],
    onProgress: (progress: { done: number; total: number }) => void,
  ): Promise<ImportResult>;
  delete(ids: string[]): Promise<void>;
}
type LibraryModule = { Library: { open(folder: string): Promise<CliLibrary> } };
type FilesModule = { filesAt(paths: string[]): Promise<unknown[]> };

export class Wornways {
  /** Its release, e.g. 0.15.0; empty when the image does not say. */
  readonly version = (process.env.WORNWAYS_TAG ?? '').replace(/^v/, '');
  readonly dir: string;
  readonly engine: Engine;
  private readonly libraryModule: LibraryModule;
  private readonly filesModule: FilesModule;

  private constructor(dir: string, engine: Engine, libraryModule: LibraryModule, filesModule: FilesModule) {
    this.dir = dir;
    this.engine = engine;
    this.libraryModule = libraryModule;
    this.filesModule = filesModule;
  }

  static async load(dir: string): Promise<Wornways> {
    const from = (file: string) => import(path.join(dir, file));
    return new Wornways(
      dir,
      (await from('packages/engine/dist/index.js')) as Engine,
      (await from('apps/cli/dist/library.js')) as LibraryModule,
      (await from('apps/cli/dist/files.js')) as FilesModule,
    );
  }

  /** The CLI's library in the cache volume (`<cache>/library`, as WORNWAYS_HOME=<cache>). */
  openLibrary(cacheDir: string): Promise<CliLibrary> {
    return this.libraryModule.Library.open(path.join(cacheDir, 'library'));
  }

  /** Adds activity files (FIT, GPX, TCX, .gz, export ZIPs) to the library; their new ids. */
  async importInto(library: CliLibrary, files: string[]): Promise<ImportResult> {
    return library.add(await this.filesModule.filesAt(files), () => {});
  }
}

/** What the CLI reported while rendering. */
export type RenderReport = {
  width: number;
  height: number;
  durationSeconds: number;
  frames: number;
  activityCount: number;
};

export type RenderProgress = { phase: 'library' | 'map' | 'rendering' | 'encoding'; progress: number };

export class RenderError extends Error {}

/** Reads the CLI's output as it comes; the terminal it runs in ends lines with \r\n or \r. */
export class OutputReader {
  private buffer = '';
  readonly lines: string[] = [];
  readonly report: Partial<RenderReport> = {};

  private readonly onProgress: (progress: RenderProgress) => void;

  constructor(onProgress: (progress: RenderProgress) => void) {
    this.onProgress = onProgress;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    const parts = this.buffer.split(/\r\n|\r|\n/);
    this.buffer = parts.pop() ?? '';
    for (const raw of parts) this.line(raw);
  }

  end(): void {
    if (this.buffer) this.line(this.buffer);
    this.buffer = '';
  }

  private line(raw: string): void {
    // eslint-disable-next-line no-control-regex
    const line = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd();
    if (!line) return;
    const frame = /^Rendering\s+frame (\d+)\/(\d+)/.exec(line);
    if (frame) {
      const total = Number(frame[2]);
      this.onProgress({ phase: 'rendering', progress: total ? Number(frame[1]) / total : 0 });
      return;
    }
    this.lines.push(line);
    const tracks = /^Tracks\s+(\d+),/.exec(line);
    if (tracks) {
      this.report.activityCount = Number(tracks[1]);
      this.onProgress({ phase: 'map', progress: 0 });
    }
    const video = /^Video\s+.*\((\d+)x(\d+), ([\d.]+) s, \d+ fps, (\d+) frames\)/.exec(line);
    if (video) {
      this.report.width = Number(video[1]);
      this.report.height = Number(video[2]);
      this.report.durationSeconds = Number(video[3]);
      this.report.frames = Number(video[4]);
    }
    if (/^Pace\s/.test(line)) this.onProgress({ phase: 'rendering', progress: 0 });
  }
}

const quote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/**
 * Runs `wornways render <flags> --out <out>` on the library in `cacheDir`. The CLI prints its
 * frame count only to a terminal, so it runs inside `script` (util-linux), which gives it one.
 */
export function render(options: {
  flags: string[];
  out: string;
  cacheDir: string;
  /** The time zone whose days and times count; the container's when left out. */
  timeZone?: string;
  onProgress: (progress: RenderProgress) => void;
  signal?: AbortSignal;
}): Promise<RenderReport> {
  const command = ['wornways', 'render', ...options.flags, '--out', options.out].map(quote).join(' ');
  const reader = new OutputReader(options.onProgress);
  return new Promise((resolve, reject) => {
    const child = spawn('script', ['-qfec', command, '/dev/null'], {
      env: {
        ...process.env,
        WORNWAYS_HOME: options.cacheDir,
        XDG_CACHE_HOME: path.join(options.cacheDir, 'xdg'),
        TERM: 'dumb',
        COLUMNS: '200',
        ...(options.timeZone ? { TZ: options.timeZone } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: options.signal,
    });
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => reader.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => reader.push(chunk));
    child.on('error', (error) => reject(new RenderError(`could not run the CLI: ${error.message}`)));
    child.on('close', (code) => {
      reader.end();
      const { width, height, durationSeconds, frames, activityCount } = reader.report;
      if (code === 0 && width && height && durationSeconds && frames)
        return resolve({ width, height, durationSeconds, frames, activityCount: activityCount ?? 0 });
      const problem = [...reader.lines].reverse().find((l) => l.startsWith('wornways: '));
      reject(
        new RenderError(problem ? problem.slice('wornways: '.length) : `the CLI stopped (exit ${code})`),
      );
    });
  });
}
