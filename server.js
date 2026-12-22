import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.use('/image/logos', express.static(path.join(__dirname, 'image', 'logos'), {
  maxAge: '30d',
  immutable: true,
}));

app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'), {
  maxAge: '7d',
}));

app.use('/image', express.static(path.join(__dirname, 'image'), {
  maxAge: '1d',
}));

app.get('/main.js', (_req, res) => {
  res.sendFile(path.join(__dirname, 'main.js'));
});

app.get('/favicon.ico', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(__dirname, 'favicon.ico'));
});

app.get(['/', '/index.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.use((req, res) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!path.extname(req.path)) {
      return res.sendFile(path.join(__dirname, 'index.html'));
    }
  }
  return res.status(404).end();
});

app.listen(PORT, HOST, () => {
  console.log(`Dreamly5 LIVE TV server running at http://${HOST}:${PORT}`);
});
