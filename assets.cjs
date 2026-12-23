const fs = require("node:fs");
const dir = "build/online";
fs.mkdirSync(dir, { recursive: true });
const files = [
  "app.js",
  "style.css",
  "logo-colorida.png",
  "logo.png",
  "ressuscitado.jpg",
];
for (const file of files) fs.copyFileSync(file, dir + "/" + file);
fs.copyFileSync("index.html", dir + "/index.html");
fs.writeFileSync(
  dir + "/_headers",
  "/*\n  X-Robots-Tag: noindex\n  X-Frame-Options: DENY\n  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'\n",
);
if (
  fs
    .readdirSync(dir)
    .some((f) => ![...files, "index.html", "_headers"].includes(f))
)
  throw Error("Arquivo inesperado na pasta de publicação");
