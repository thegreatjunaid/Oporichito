# অপরিচিত (Oporichito)

Anonymous random chat for Bangladesh, in Bangla and English: text, voice messages, emoji reactions and seen receipts. Node.js, Express, Socket.IO. No accounts, no chat storage.

    npm install
    npm start        # http://localhost:3000  (open two tabs)
    npm test         # automated checks
    npm run load -- 2000 60   # 2,000 simulated users for 60 seconds

Production setup: see `docs/DEPLOY.md`.

## Files
- `server.js`: matching, relay, limits, reports, bans, admin stats
- `config.js`: settings (from `.env`)
- `lib/filter.js`: hides links, emails and phone numbers; word list from `data/badwords.txt`
- `lib/store.js`: bans saved to `data/bans.json`, reports saved to `data/reports.jsonl`
- `public/`: chat page, Privacy and Terms pages, blocked-country page
- `deploy/nginx.conf`, `ecosystem.config.js`, `Dockerfile`, `docker-compose.yml`
- `test/smoke.js`, `test/load.js`
