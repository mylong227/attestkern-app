import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** Git 2.29 cannot consume GIT_CONFIG_COUNT; askpass keeps the token out of argv and disk. */
export class GitHubPushCredential {
  private readonly directory: string;
  private readonly executable: string;
  public constructor(private readonly token: string) {
    this.directory = mkdtempSync(join(tmpdir(), 'attestkern-git-auth-'));
    this.executable = join(this.directory, process.platform === 'win32' ? 'askpass.cmd' : 'askpass.sh');
    const script = process.platform === 'win32'
      ? '@echo off\r\necho %~1 | %SystemRoot%\\System32\\findstr.exe /I "Username" >nul\r\nif errorlevel 1 (echo %ATTESTKERN_GIT_PUSH_TOKEN%) else (echo x-access-token)\r\n'
      : '#!/bin/sh\ncase "$1" in *Username*) printf "%s\\n" x-access-token ;; *) printf "%s\\n" "$ATTESTKERN_GIT_PUSH_TOKEN" ;; esac\n';
    writeFileSync(this.executable, script, { encoding: 'utf8', mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(this.executable, 0o700);
  }
  public environment(): NodeJS.ProcessEnv {
    return {
      GIT_ASKPASS: this.executable,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '0',
      ATTESTKERN_GIT_PUSH_TOKEN: this.token,
      GIT_TRACE: '0',
      GIT_TRACE_CURL: '0',
      GIT_CURL_VERBOSE: '0',
    };
  }
  public dispose(): void { rmSync(this.directory, { recursive: true, force: true }); }
}
