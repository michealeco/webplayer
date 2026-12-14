import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { mediaProxyPlugin } from './server/mediaProxy.ts';

const SERVER_ENV_KEYS = [
  'GOFILE_API_TOKEN',
  'ALLOW_LOCAL_MEDIA_HOSTS',
  'PROXY_SECRET',
  'NEXTCLOUD_URL',
  'NEXTCLOUD_USER',
  'NEXTCLOUD_APP_PASSWORD',
  'NEXTCLOUD_PASSWORD',
  'NEXTCLOUD_ROOT',
  'LOCAL_MEDIA_ROOT',
];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  for (const key of SERVER_ENV_KEYS) {
    if (env[key] && !process.env[key]) {
      process.env[key] = env[key];
    }
  }

  return {
    plugins: [react(), mediaProxyPlugin()],
  };
});
