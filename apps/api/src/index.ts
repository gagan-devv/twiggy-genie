import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { CommerceService } from './commerce/service.js';
import { createDb } from './db/client.js';

const port = Number(process.env.PORT ?? 3001);
const { db } = createDb();
const app = createApp(db);
const sweeperService = new CommerceService(db);

const sweeper = setInterval(() => {
  void sweeperService.syncAllActiveOrders().catch((err) => {
    console.error('Order lifecycle sweeper error:', err);
  });
}, 15_000);
sweeper.unref();

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Twiggy API listening on http://localhost:${info.port}`);
});
