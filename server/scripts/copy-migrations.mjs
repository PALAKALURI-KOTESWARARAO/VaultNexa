import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve('src/db/migrations');
const destDir = path.resolve('dist/db/migrations');

fs.mkdirSync(destDir, { recursive: true });
for (const entry of fs.readdirSync(srcDir)) {
  if (entry.endsWith('.sql')) {
    fs.copyFileSync(path.join(srcDir, entry), path.join(destDir, entry));
  }
}
