import { readFile, stat } from 'node:fs/promises';
import { DEFAULT_DEMO_PROFILE, normalizeDemoProfile } from '../../src/features/demo-mode/demoText.js';

const MAX_PROFILE_BYTES = 64 * 1024;

/** Read the ignored deployment Profile for each page load without exposing its path or contents on failure. */
export async function readDemoProfile(config) {
  if (!config.profilePath) return DEFAULT_DEMO_PROFILE;
  try {
    const info = await stat(config.profilePath);
    if (!info.isFile() || info.size > MAX_PROFILE_BYTES) throw new Error('Invalid Demo Profile');
    const source = await readFile(config.profilePath, 'utf8');
    return normalizeDemoProfile(JSON.parse(source));
  } catch (error) {
    if (!config.profileRequired && error?.code === 'ENOENT') return DEFAULT_DEMO_PROFILE;
    throw new Error('Demo Profile is unavailable');
  }
}
