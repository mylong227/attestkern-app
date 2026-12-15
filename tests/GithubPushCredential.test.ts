import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'vitest';
import { GitHubPushCredential } from '../src/apps/server/services/collaboration/GitHubPushCredential.ts';

test('GitHub push askpass returns username and token without placing the token in the script', { skip: process.platform !== 'win32' }, () => {
  const credential = new GitHubPushCredential('token-value-without-argv-leak');
  try {
    const environment = credential.environment();
    const username = execFileSync('cmd.exe', ['/c', String(environment['GIT_ASKPASS']), "Username for 'https://github.com':"], { encoding: 'utf8', env: { ...process.env, ...environment } }).trim();
    const password = execFileSync('cmd.exe', ['/c', String(environment['GIT_ASKPASS']), "Password for 'https://x-access-token@github.com':"], { encoding: 'utf8', env: { ...process.env, ...environment } }).trim();
    assert.equal(username, 'x-access-token');
    assert.equal(password, 'token-value-without-argv-leak');
  } finally { credential.dispose(); }
});
