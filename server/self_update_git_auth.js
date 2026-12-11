import fs from 'node:fs';

// A saved GitHub PAT is for GitHub HTTPS only. Other remotes can use Git's
// existing SSH agent or credential helper without receiving this saved PAT.
export function selfUpdateFetchEnvironment(remoteUrl, token, { dir, askpassPath, askpassCmdPath }) {
  const env = { GIT_TERMINAL_PROMPT: '0' };
  if (!token) return env;
  try {
    if (new URL(remoteUrl).origin !== 'https://github.com') return env;
  } catch {
    return env;
  }

  const script = [
    '#!/usr/bin/env node',
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    'const dir = process.env.SELF_UPDATE_CONFIG_DIR || "";',
    'try {',
    '  const cfg = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));',
    '  process.stdout.write(String(cfg.token || ""));',
    '} catch {}',
  ].join('\n');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(askpassPath, script, 'utf8');
  if (process.platform === 'win32') {
    fs.writeFileSync(askpassCmdPath, `@echo off\r\n"${process.execPath}" "${askpassPath}"\r\n`, 'utf8');
  } else {
    fs.chmodSync(askpassPath, 0o700);
  }
  const configIndex = Number(process.env.GIT_CONFIG_COUNT || 0);
  return {
    ...env,
    GIT_ASKPASS: process.platform === 'win32' ? askpassCmdPath : askpassPath,
    SELF_UPDATE_CONFIG_DIR: dir,
    // Do not send the saved PAT to a destination reached by a redirect.
    GIT_CONFIG_COUNT: String(configIndex + 1),
    [`GIT_CONFIG_KEY_${configIndex}`]: 'http.followRedirects',
    [`GIT_CONFIG_VALUE_${configIndex}`]: 'false',
  };
}
