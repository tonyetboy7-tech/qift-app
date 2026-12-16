// Vercel build step: copies the post-quantum code the browser needs into public/pq (server.mjs serves it from lib/pq)
import fs from 'node:fs';
fs.mkdirSync('public/pq', { recursive: true });
for (const f of fs.readdirSync('lib/pq')) if (f.endsWith('.mjs')) fs.copyFileSync('lib/pq/' + f, 'public/pq/' + f);
console.log('copied lib/pq to public/pq');
