import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 8088;
const swaggerJsonPath = path.resolve(__dirname, '../docs/swagger.json');
const openapiYamlPath = path.resolve(__dirname, '../docs/openapi.yaml');

// Interactive Swagger UI HTML
const swaggerHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Litly API - Swagger UI</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  <link rel="icon" type="image/png" href="https://unpkg.com/swagger-ui-dist@5/favicon-32x32.png" />
  <style>
    html { box-sizing: border-box; overflow: -moz-scrollbars-vertical; overflow-y: scroll; }
    *, *:before, *:after { box-sizing: inherit; }
    body { margin: 0; background: #fafafa; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    .topbar { display: none; }
    .banner {
      background: #1e293b;
      color: #f8fafc;
      padding: 12px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 14px;
    }
    .banner a {
      color: #38bdf8;
      text-decoration: none;
      margin-left: 16px;
      font-weight: 500;
    }
    .banner a:hover { text-decoration: underline; }
    .badge {
      background: #10b981;
      color: white;
      padding: 2px 8px;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="banner">
    <div>
      <strong>Litly Serverless API</strong>
      <span class="badge" style="margin-left: 8px;">Local Dev</span>
    </div>
    <div>
      <span>Target API: <code>http://127.0.0.1:3000</code></span>
      <a href="/redoc">View Redoc</a>
      <a href="/swagger.json" target="_blank">swagger.json</a>
      <a href="/openapi.yaml" target="_blank">openapi.yaml</a>
    </div>
  </div>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function() {
      window.ui = SwaggerUIBundle({
        url: '/swagger.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIStandalonePreset
        ],
        plugins: [
          SwaggerUIBundle.plugins.DownloadUrl
        ],
        layout: "BaseLayout",
        defaultModelsExpandDepth: 2,
        defaultModelExpandDepth: 2,
        docExpansion: "list",
        persistAuthorization: true
      });
    };
  </script>
</body>
</html>`;

// Redoc Technical Reader HTML
const redocHtml = `<!DOCTYPE html>
<html>
  <head>
    <title>Litly API Reference - Redoc</title>
    <meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link href="https://fonts.googleapis.com/css?family=Montserrat:300,400,700|Roboto:300,400,700" rel="stylesheet">
    <style>body { margin: 0; padding: 0; }</style>
  </head>
  <body>
    <div style="background: #1e293b; color: #f8fafc; padding: 12px 24px; font-family: sans-serif; font-size: 14px; display: flex; justify-content: space-between;">
      <span><strong>Litly API Reference</strong> (Redoc)</span>
      <a href="/" style="color: #38bdf8; text-decoration: none;">Switch to Interactive Swagger UI</a>
    </div>
    <redoc spec-url="/swagger.json"></redoc>
    <script src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script>
  </body>
</html>`;

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = req.url.split('?')[0];

  if (url === '/' || url === '/docs' || url === '/swagger') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(swaggerHtml);
  } else if (url === '/redoc') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(redocHtml);
  } else if (url === '/swagger.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    fs.createReadStream(swaggerJsonPath).pipe(res);
  } else if (url === '/openapi.yaml') {
    res.writeHead(200, { 'Content-Type': 'text/yaml' });
    fs.createReadStream(openapiYamlPath).pipe(res);
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }
});

server.listen(PORT, () => {
  console.log(`\n============================================================`);
  console.log(`🚀 Litly Swagger UI Server Running`);
  console.log(`============================================================`);
  console.log(`👉 Interactive Swagger UI : http://localhost:${PORT}`);
  console.log(`👉 Redoc API Reference    : http://localhost:${PORT}/redoc`);
  console.log(`👉 Raw Swagger JSON       : http://localhost:${PORT}/swagger.json`);
  console.log(`👉 Raw OpenAPI YAML       : http://localhost:${PORT}/openapi.yaml`);
  console.log(`\nConnected Target API      : http://127.0.0.1:3000 (sam local start-api)`);
  console.log(`Press Ctrl+C to terminate the documentation server.`);
  console.log(`============================================================\n`);
});