import { serve } from '@hono/node-server';
import { createApp } from './app.js';

const { app, services } = createApp();
const { port, host } = services.config;

const server = serve(
  {
    fetch: app.fetch,
    port,
    hostname: host,
  },
  (info) => {
    console.log(
      `[StudyShelf] Server listening on http://${info.address}:${info.port} (authMode=${services.config.authMode})`
    );
  }
);

function shutdown() {
  server.close(() => {
    services.db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
