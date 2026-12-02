import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'chat-mindmap');

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(`Source path not found: ${src}`);
  }
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

const serverBundle = path.join(rootDir, 'server', 'dist', 'index.cjs');
const webBundle = path.join(rootDir, 'web', 'dist', 'index.html');

if (!fs.existsSync(serverBundle)) {
  console.error('Missing server bundle. Run `npm run build` first.');
  process.exit(1);
}
if (!fs.existsSync(webBundle)) {
  console.error('Missing web bundle. Run `npm run build` first.');
  process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });

// Sync plugin manifest, mcp_config, assets, rules
copyRecursive(path.join(rootDir, 'plugin'), targetDir);

// Sync built server bundle
copyRecursive(serverBundle, path.join(targetDir, 'server', 'dist', 'index.cjs'));

// Sync built single-file web app
copyRecursive(webBundle, path.join(targetDir, 'web', 'dist', 'index.html'));

console.log(`Successfully deployed chat-mindmap plugin to: ${targetDir}`);
