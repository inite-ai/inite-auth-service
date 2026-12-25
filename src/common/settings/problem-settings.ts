import type { SettingDef } from './settings.registry';

/** Runtime settings of error bodies (src/common/problem). */
export const PROBLEM_SETTINGS: readonly SettingDef[] = [
  {
    key: 'PROBLEM_LEGACY_MEMBERS',
    type: 'flag',
    group: 'API',
    label: 'Old members in error bodies',
    description:
      'An error outside the OAuth, SCIM and well-known routes is an RFC 9457 problem document ' +
      '(`type`, `title`, `status`, `detail`, `instance`, `code`). On = it also carries the members ' +
      'the API had before, `statusCode`, `message` and `error`, for clients that still read them. ' +
      'Off = those three are left out. Turn off once every client reads the problem members; turn ' +
      'back on if one breaks. Protocol-defined error bodies are the same either way.',
    default: 'true',
  },
];
