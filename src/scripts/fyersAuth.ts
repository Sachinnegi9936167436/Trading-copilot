import http from 'node:http';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import fs from 'node:fs';
import path from 'node:path';
import { fyersModel } from 'fyers-api-v3';
import { loadConfig } from '../config/env.js';

function upsertEnvVar(envPath: string, key: string, value: string): void {
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const line = `${key}=${value}`;
  const regex = new RegExp(`^${key}=.*$`, 'm');
  if (regex.test(content)) {
    content = content.replace(regex, line);
  } else {
    content = content.trimEnd() + (content.length > 0 ? '\n' : '') + line + '\n';
  }
  fs.writeFileSync(envPath, content, 'utf8');
}

function extractAuthCode(rawInput: string): string {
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

function waitForLocalCallback(redirectUri: string): Promise<string> {
  const url = new URL(redirectUri);
  const port = Number(url.port) || 3000;
  const host = url.hostname;
  const expectedPath = url.pathname || '/callback';

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (!req.url) return;
      const reqUrl = new URL(req.url, `http://${host}:${port}`);
      if (reqUrl.pathname !== expectedPath) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      const authCode = reqUrl.searchParams.get('auth_code');
      if (!authCode) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end('<h2>Missing auth_code in callback URL.</h2>');
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<h2>FYERS Auth Successful!</h2><p>Access token is being saved to .env. You can close this browser tab.</p>',
      );
      server.close();
      resolve(authCode);
    });

    server.on('error', (err) => reject(err));
    server.listen(port, host);
  });
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  if (!cfg.FYERS_APP_ID || !cfg.FYERS_SECRET_KEY) {
    console.error('Error: FYERS_APP_ID and FYERS_SECRET_KEY must be set in .env');
    process.exit(1);
  }

  const fyers = new fyersModel();
  fyers.setAppId(cfg.FYERS_APP_ID);
  fyers.setRedirectUrl(cfg.FYERS_REDIRECT_URI);

  const authUrl = fyers.generateAuthCode();
  console.log('\n=== FYERS API v3 Morning Auth Helper ===');
  console.log('1. Open this URL in your browser and log in:');
  console.log(`\n   ${authUrl}\n`);

  let authCode = '';
  const isLocalRedirect =
    cfg.FYERS_REDIRECT_URI.includes('127.0.0.1') || cfg.FYERS_REDIRECT_URI.includes('localhost');

  if (isLocalRedirect) {
    console.log(`2. Listening on ${cfg.FYERS_REDIRECT_URI} to capture auth_code automatically...`);
    authCode = await waitForLocalCallback(cfg.FYERS_REDIRECT_URI);
  } else {
    console.log('2. After login, copy the redirected URL or auth_code.');
    const rl = readline.createInterface({ input, output });
    try {
      const raw = await rl.question('\nPaste auth_code (or full redirect URL) here: ');
      authCode = extractAuthCode(raw);
    } finally {
      rl.close();
    }
  }

  if (!authCode) {
    console.error('Aborted: empty auth_code');
    process.exit(1);
  }

  const res = (await fyers.generate_access_token({
    client_id: cfg.FYERS_APP_ID,
    secret_key: cfg.FYERS_SECRET_KEY,
    auth_code: authCode,
  })) as { s?: string; access_token?: string; message?: string };

  if (res?.s !== 'ok' || !res.access_token) {
    console.error('Failed to exchange auth_code:', res);
    process.exit(1);
  }

  const envPath = path.resolve(process.cwd(), '.env');
  upsertEnvVar(envPath, 'FYERS_ACCESS_TOKEN', res.access_token);
  console.log(`\nSuccess! FYERS_ACCESS_TOKEN updated in ${envPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
