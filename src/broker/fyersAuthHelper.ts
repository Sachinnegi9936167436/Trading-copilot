import fs from 'node:fs';
import { fyersModel } from 'fyers-api-v3';

/**
 * Extracts the FYERS `auth_code` from either a raw code or a full redirect URL.
 */
export function extractAuthCode(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (trimmed.includes('auth_code=')) {
    const match = trimmed.match(/auth_code=([^&]+)/);
    return match ? match[1] : trimmed;
  }
  if (trimmed.includes('&')) {
    return trimmed.split('&')[0].trim();
  }
  return trimmed;
}

/**
 * Generates the FYERS OAuth login URL for obtaining an auth_code.
 */
export function generateFyersAuthUrl(appId: string, redirectUri: string): string {
  const fyers = new fyersModel();
  fyers.setAppId(appId);
  fyers.setRedirectUrl(redirectUri);
  return fyers.generateAuthCode();
}

/**
 * Exchanges a FYERS auth_code (or redirect URL) for an access token.
 */
export async function exchangeFyersAuthCode(
  appId: string,
  secretKey: string,
  redirectUri: string,
  rawAuthInput: string,
): Promise<string> {
  const authCode = extractAuthCode(rawAuthInput);
  if (!authCode) {
    throw new Error('Empty auth_code.');
  }

  const fyers = new fyersModel();
  fyers.setAppId(appId);
  fyers.setRedirectUrl(redirectUri);

  const res = (await fyers.generate_access_token({
    client_id: appId,
    secret_key: secretKey,
    auth_code: authCode,
  })) as { s?: string; access_token?: string; message?: string };

  if (res?.s !== 'ok' || !res.access_token) {
    throw new Error(res?.message || 'Failed to exchange auth_code for access token.');
  }

  return res.access_token;
}

/**
 * Updates or inserts a key=value line in a local .env file if it exists.
 */
export function upsertEnvFileIfPresent(envPath: string, key: string, value: string): boolean {
  if (!fs.existsSync(envPath)) return false;
  let content = fs.readFileSync(envPath, 'utf8');
  const line = `${key}=${value}`;
  const regex = new RegExp(`^${key}=.*$`, 'm');
  if (regex.test(content)) {
    content = content.replace(regex, line);
  } else {
    content = content.trimEnd() + (content.length > 0 ? '\n' : '') + line + '\n';
  }
  fs.writeFileSync(envPath, content, 'utf8');
  return true;
}
