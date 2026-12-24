// A render request (GraphQL input) as the Wornways CLI's flags, checked by the CLI's own
// settings table, so a setting is valid here exactly when the CLI takes it.
import type { SettingDefinition, Wornways } from './wornways.ts';

export type RenderInput = {
  title?: string | null;
  preset?: string | null;
  from?: string | null;
  to?: string | null;
  sports?: readonly string[] | null;
  /** The hub's activity ids (the activities service). */
  activityIds?: readonly string[] | null;
  durationSeconds?: number | null;
  size?: string | null;
  camera?: string | null;
  /** Any other setting of the CLI, by its flag name; switches as "true" or "false". */
  settings?: readonly { name: string; value: string }[] | null;
  share?: boolean | null;
  /** Asked for by an automation, not by hand. */
  automatic?: boolean | null;
  /** Tell the owner when the video is ready, or why it is not. */
  notify?: boolean | null;
  /** The time zone whose days and times count, e.g. Europe/Budapest; the server's when left out. */
  timeZone?: string | null;
};

export type UserError = { path: string[]; code: string; message: string };

export type CheckedRender = {
  /** The CLI flags, `--out` aside. */
  flags: string[];
  /** The settings as given, for the record. */
  settings: { name: string; value: string }[];
  title: string;
  preset: string | null;
};

/** Settings the request names through its own fields, or never (the selection by id). */
const OWN_FIELDS: Record<string, string> = {
  preset: 'preset',
  from: 'from',
  to: 'to',
  sport: 'sports',
  duration: 'durationSeconds',
  size: 'size',
  camera: 'camera',
  activity: 'activityIds',
};

const PRESET_TITLES: Record<string, string> = {
  recap: 'Recap',
  'all-at-once': 'All at once',
  'multiday-trip': 'Multi-day trip',
  highlight: 'Highlight',
};

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

function defaultTitle(input: RenderInput): string {
  const kind = PRESET_TITLES[input.preset ?? ''] ?? 'Replay';
  const period =
    input.from && input.to && input.from !== input.to
      ? `${input.from} – ${input.to}`
      : (input.from ??
        input.to ??
        (input.activityIds?.length ? `${input.activityIds.length} activities` : 'all'));
  return `${kind} ${period}`;
}

/**
 * Checks the request against the CLI's settings and turns it into flags. `trackIds` are the
 * library ids of the activities named by `activityIds` (resolved by the caller).
 */
export function checkRender(
  wornways: Wornways,
  input: RenderInput,
  trackIds: string[],
): { render: CheckedRender } | { errors: UserError[] } {
  const { SETTINGS, parseSettings, SettingsError } = wornways.engine;
  const known = new Map(SETTINGS.map((s) => [s.name, s]));
  const errors: UserError[] = [];

  const given: { name: string; value: string }[] = [];
  const add = (name: string, value: string | number | readonly string[] | null | undefined) => {
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) return;
    given.push({ name, value: Array.isArray(value) ? value.join(',') : String(value) });
  };
  add('preset', input.preset);
  add('from', input.from);
  add('to', input.to);
  add('sport', input.sports);
  add('duration', input.durationSeconds);
  add('size', input.size);
  add('camera', input.camera);
  (input.settings ?? []).forEach((setting, index) => {
    const definition = known.get(setting.name);
    if (!definition) {
      errors.push({
        path: ['input', 'settings', String(index)],
        code: 'UNKNOWN_SETTING',
        message: `no setting ${setting.name}`,
      });
    } else if (OWN_FIELDS[setting.name]) {
      errors.push({
        path: ['input', 'settings', String(index)],
        code: 'USE_FIELD',
        message: `set ${setting.name} with the ${OWN_FIELDS[setting.name]} field`,
      });
    } else if (definition.kind.type === 'switch' && !['true', 'false'].includes(setting.value)) {
      errors.push({
        path: ['input', 'settings', String(index)],
        code: 'INVALID',
        message: `${setting.name} is true or false`,
      });
    } else given.push({ name: setting.name, value: setting.value });
  });
  if (input.timeZone && !isTimeZone(input.timeZone))
    errors.push({ path: ['input', 'timeZone'], code: 'INVALID', message: `no time zone ${input.timeZone}` });
  if (errors.length) return { errors };

  const parseInput: Record<string, string | boolean | readonly string[] | undefined> = {};
  for (const { name, value } of given)
    parseInput[name] = known.get(name)?.kind.type === 'switch' ? value === 'true' : value;
  if (trackIds.length) parseInput['activity'] = trackIds;
  try {
    parseSettings(parseInput);
  } catch (error) {
    if (error instanceof SettingsError) {
      const field = OWN_FIELDS[error.setting];
      const index = (input.settings ?? []).findIndex((s) => s.name === error.setting);
      return {
        errors: [
          {
            path: field ? ['input', field] : ['input', 'settings', String(Math.max(index, 0))],
            code: 'INVALID',
            message: `${error.setting}: ${error.message}`,
          },
        ],
      };
    }
    throw error;
  }

  const flags: string[] = [];
  for (const { name, value } of given) {
    if (known.get(name)?.kind.type === 'switch') flags.push(value === 'true' ? `--${name}` : `--no-${name}`);
    else flags.push(`--${name}`, value);
  }
  for (const id of trackIds) flags.push('--activity-id', id);

  return {
    render: {
      flags,
      settings: given,
      title: input.title?.trim() || defaultTitle(input),
      preset: input.preset ?? null,
    },
  };
}

/** The CLI's settings, for the admin app's form and for Claude. */
export function settingDescriptions(wornways: Wornways) {
  const { SETTINGS, GROUP_LABELS } = wornways.engine;
  return SETTINGS.map((s: SettingDefinition) => ({
    name: s.name,
    group: GROUP_LABELS[s.group] ?? s.group,
    help: s.help,
    type: s.kind.type,
    choices: s.kind.choices ? [...s.kind.choices] : [],
    defaultValue: s.default === null ? (s.automatic ?? null) : String(s.default),
  }));
}
