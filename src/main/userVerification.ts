import type { BaseWindow } from 'electron';
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { UiLanguage } from '../shared/types';

/** `unavailable`: Windows Hello (PIN, fingerprint, face) is not set up or not allowed on this computer. */
export type VerificationResult = 'verified' | 'cancelled' | 'unavailable' | 'failed';

/** Longer than Windows itself waits; only a hung helper reaches it. */
const VERIFICATION_TIMEOUT_MS = 180_000;
const RESULT_PREFIX = 'orbit-verification:';

/** Hardcoded prompt literals so no dynamic or untrusted text can ever enter the PowerShell script. */
const VERIFICATION_MESSAGES: Record<UiLanguage, string> = {
  en: 'Verify your identity to access saved account details.',
  tr: 'Kayıtlı hesap bilgilerine erişmek için kimliğinizi doğrulayın.',
};

/**
 * Electron has no API for Windows Hello, so Windows PowerShell calls UserConsentVerifier. The script is
 * constant except for the window handle (a number) and a compile-time language literal; it gets no password and no text of a page.
 */
export function buildVerificationScript(windowHandle: bigint, lang: UiLanguage = 'en'): string {
  const prompt = lang === 'tr' ? VERIFICATION_MESSAGES.tr : VERIFICATION_MESSAGES.en;
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$verifier = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
$resultType = [Windows.Security.Credentials.UI.UserConsentVerificationResult, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
public interface IUserConsentVerifierInterop {
  [return: MarshalAs(UnmanagedType.IInspectable)]
  object RequestVerificationForWindowAsync(IntPtr window, [MarshalAs(UnmanagedType.HString)] string message, [In] ref Guid riid);
}
public static class OrbitVerification {
  public static object Request(object factory, long window, string message, Guid riid) {
    return ((IUserConsentVerifierInterop)factory).RequestVerificationForWindowAsync(new IntPtr(window), message, ref riid);
  }
}
'@
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } |
  Select-Object -First 1
$asTask = $asTask.MakeGenericMethod($resultType)
$factory = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeMarshal]::GetActivationFactory($verifier)
$message = '${prompt}'
$operation = [OrbitVerification]::Request($factory, ${windowHandle}, $message, $asTask.GetParameters()[0].ParameterType.GUID)
$task = $asTask.Invoke($null, @($operation))
$task.Wait()
[Console]::Out.WriteLine('${RESULT_PREFIX}' + $task.Result)
`;
}

/** Reads the helper's answer. Anything but a clear "Verified" is not a permission. */
export function parseVerificationOutput(output: string): VerificationResult {
  const line = output.split(/\r?\n/).find((l) => l.startsWith(RESULT_PREFIX));
  switch (line?.slice(RESULT_PREFIX.length).trim()) {
    case 'Verified':
      return 'verified';
    case 'Canceled':
    case 'RetriesExhausted':
      return 'cancelled';
    case 'DeviceNotPresent':
    case 'NotConfiguredForUser':
    case 'DisabledByPolicy':
      return 'unavailable';
    default:
      return 'failed';
  }
}

/** Asks for the Windows PIN, fingerprint or face over `window`. Never throws. */
export function verifyWindowsUser(window: BaseWindow, lang: UiLanguage = 'en'): Promise<VerificationResult> {
  if (process.platform !== 'win32') return Promise.resolve('unavailable');
  return new Promise((resolve) => {
    const handle = window.getNativeWindowHandle();
    const script = buildVerificationScript(
      handle.length >= 8 ? handle.readBigInt64LE() : BigInt(handle.readInt32LE()),
      lang
    );
    // The full path: a powershell.exe elsewhere on PATH must not answer for Windows
    const powershell = path.join(
      process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'
    );
    const child = spawn(
      powershell,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: VERIFICATION_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk));
    child.stderr.on('data', (chunk: Buffer) => (errors += chunk));
    child.once('error', (err) => {
      console.error('[UserVerification] Could not start the helper:', err);
      resolve('failed');
    });
    child.once('close', () => {
      const result = parseVerificationOutput(output);
      if (result === 'failed') console.error('[UserVerification] Verification failed:', errors.slice(0, 500));
      resolve(result);
    });
  });
}
