import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 8000);
const types = new Map([
  ["index.html", "text/html"],
  ["styles.css", "text/css"],
  ["app.mjs", "text/javascript"],
  ["analyzer.mjs", "text/javascript"],
]);

const server = createServer(async (request, response) => {
  const path = request.url.split("?")[0].slice(1) || "index.html";
  const type = types.get(path);
  if (!type) {
    response.writeHead(404).end("Not found");
    return;
  }

  try {
    const body = await readFile(new URL(`../${path}`, import.meta.url));
    response.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" }).end(body);
  } catch {
    response.writeHead(500).end("Could not read the file");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`GitHub Repository Analyzer is running at http://127.0.0.1:${server.address().port}`);
});
