import { spawn } from 'node:child_process';
import { AppError } from '../../runtime/AppError.ts';

/**
 * User-scoped Windows DPAPI codec for the credential store. Plaintext crosses
 * the child process boundary only on stdin/stdout; it is never placed in argv,
 * environment variables, log messages, or returned errors.
 */
export class DpapiCredentialCodec {
  private static readonly MAX_INPUT_CHARS = 131_072;
  private static readonly MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
  private static readonly PROTECT_SCRIPT = [
    '$s = [Console]::In.ReadToEnd()',
    'if ($s.Length -eq 0) { exit 2 }',
    '$sec = ConvertTo-SecureString -String $s -AsPlainText -Force',
    'ConvertFrom-SecureString -SecureString $sec',
  ].join('; ');
  private static readonly UNPROTECT_SCRIPT = [
    '$h = [Console]::In.ReadToEnd().Trim()',
    'if ($h.Length -eq 0) { exit 2 }',
    '$sec = ConvertTo-SecureString -String $h',
    '$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)',
    'try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }',
  ].join('; ');

  public static available(): boolean {
    return process.platform === 'win32';
  }

  public async protect(plaintext: string): Promise<string> {
    if (!DpapiCredentialCodec.available()) throw AppError.unavailable('DPAPI is unavailable on this platform');
    if (plaintext.length === 0 || plaintext.length > DpapiCredentialCodec.MAX_INPUT_CHARS || plaintext.includes('\0')) {
      throw AppError.validation('DPAPI input is invalid');
    }
    const output = (await this.invoke(DpapiCredentialCodec.PROTECT_SCRIPT, plaintext)).trim();
    if (!/^[a-fA-F0-9]+$/u.test(output) || output.length % 2 !== 0) throw AppError.internal('DPAPI returned an invalid protected value', 'none');
    return output;
  }

  public async unprotect(ciphertext: string): Promise<string> {
    if (!DpapiCredentialCodec.available()) throw AppError.unavailable('DPAPI is unavailable on this platform');
    if (!/^[a-fA-F0-9]+$/u.test(ciphertext) || ciphertext.length > DpapiCredentialCodec.MAX_INPUT_CHARS || ciphertext.length % 2 !== 0) {
      throw AppError.validation('DPAPI input is invalid');
    }
    const plaintext = await this.invoke(DpapiCredentialCodec.UNPROTECT_SCRIPT, ciphertext);
    if (plaintext.length === 0) throw AppError.internal('DPAPI returned an empty value', 'none');
    return plaintext;
  }

  private invoke(script: string, input: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const key of Object.keys(env)) {
        if (key.toLowerCase() === 'psmodulepath') delete env[key];
      }
      env['PSModulePath'] = `${process.env['SystemRoot'] ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\Modules`;
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const output: Buffer[] = [];
      let outputBytes = 0;
      let failed = false;
      const finish = (error?: Error): void => {
        if (error !== undefined) reject(error);
        else resolve(Buffer.concat(output).toString('utf8'));
      };
      child.stdout.on('data', (chunk: Buffer) => {
        outputBytes += chunk.byteLength;
        if (outputBytes > DpapiCredentialCodec.MAX_OUTPUT_BYTES) {
          failed = true;
          child.kill();
          return;
        }
        output.push(chunk);
      });
      child.stderr.resume();
      child.once('error', () => finish(AppError.unavailable('DPAPI helper could not be started')));
      child.once('close', (code) => {
        if (failed) finish(AppError.unavailable('DPAPI helper exceeded its output bound'));
        else if (code !== 0) finish(AppError.unavailable('DPAPI helper failed'));
        else finish();
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(input, 'utf8');
    });
  }
}
