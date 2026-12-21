import { spawn } from 'node:child_process';

console.log('Starting Portfolio Tracker on http://0.0.0.0:3000...');

const server = spawn('npx', ['tsx', 'server/index.ts'], {
  stdio: 'inherit',
  env: { ...process.env, PORT: process.env.PORT || '3000' },
});

const cleanup = () => {
  try {
    server.kill();
  } catch {
    // ignore
  }
  process.exit(0);
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
