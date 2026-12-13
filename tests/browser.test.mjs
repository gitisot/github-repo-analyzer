import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const browserPath = process.env.BROWSER_PATH;
const projectPath = "/github-repo-analyzer/";
const files = { "index.html": "text/html", "app.mjs": "text/javascript", "analyzer.mjs": "text/javascript", "styles.css": "text/css" };

async function until(read) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(100);
  }
  assert.fail("Timed out waiting for the browser.");
}

function mockApi() {
  Object.defineProperty(AbortSignal, "timeout", { value: undefined });
  window.apiCalls = 0;
  window.fetch = async (input) => {
    const { pathname } = new URL(input);
    window.apiCalls += 1;
    if (window.rateLimited) {
      return Response.json({ message: "Secondary rate limit" }, { status: 429, headers: { "retry-after": "90" } });
    }
    if (pathname.includes("/git/trees/")) {
      await new Promise((resolve) => { window.releaseTree = resolve; });
      return Response.json({
        truncated: false,
        tree: ["README.bak", "tests/helpers.js", "tests/routing.cs", "SECURITY.md.template"]
          .map((path) => ({ path, type: "blob", mode: "100644" })),
      });
    }
    if (pathname === "/search/issues") return Response.json({ incomplete_results: true, total_count: 99 });
    return Response.json({ full_name: "sample/project", default_branch: "main", stargazers_count: 123, updated_at: 0 });
  };
}

test("browser keeps progressive and partial results readable at mobile widths", {
  skip: !browserPath && "Set BROWSER_PATH to a Chromium-based browser executable.",
  timeout: 30_000,
}, async (context) => {
  const server = createServer(async (request, response) => {
    const name = request.url === projectPath ? "index.html" : request.url.slice(projectPath.length);
    if (!request.url.startsWith(projectPath) || !Object.hasOwn(files, name)) return response.writeHead(404).end();
    let body = await readFile(new URL(`../${name}`, import.meta.url), "utf8");
    if (name === "index.html") body = body.replace("</head>", () => `<script>(${mockApi})()</script></head>`);
    response.writeHead(200, { "Content-Type": `${files[name]}; charset=utf-8` }).end(body);
  });
  context.after(() => server.close());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(join(temp, "repo-analyzer-test-"));
  const browser = spawn(browserPath, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--disable-background-networking", "--no-proxy-server",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  const exited = once(browser, "exit").catch(() => undefined);
  let socket;
  context.after(async () => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ id: 0, method: "Browser.close" }));
      socket.close();
      await Promise.race([exited, delay(2_000)]);
    }
    if (browser.exitCode === null && browser.signalCode === null && browser.pid) {
      browser.kill();
      await exited;
    }
    const resolved = await realpath(profile);
    assert.equal(resolved, profile);
    assert.equal(dirname(resolved), temp);
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const controlPort = await until(async () => {
    const contents = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    return Number.parseInt(contents, 10);
  });
  const target = await until(async () => {
    const items = await (await fetch(`http://127.0.0.1:${controlPort}/json/list`)).json();
    return items.find(({ type, url }) => type === "page" && url === "about:blank");
  });
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");

  let id = 0;
  const commands = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const command = commands.get(message.id);
    if (!command) return;
    commands.delete(message.id);
    if (message.error) command.reject(new Error(message.error.message));
    else command.resolve(message.result);
  });

  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      commands.set(++id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, returnByValue: true });
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
    return result.value;
  }

  await call("Page.enable");
  await call("Network.enable");
  await call("Network.setBlockedURLs", { urls: ["*api.github.com*"] });
  await call("Page.navigate", { url: `http://127.0.0.1:${server.address().port}${projectPath}` });
  const ready = () => evaluate("document.querySelector('#analyze-button')?.disabled === false");
  await until(ready);
  await evaluate("document.querySelector('[data-example]').click()");
  await until(() => evaluate("typeof window.releaseTree === 'function'"));
  assert.equal(await evaluate("document.querySelector('#metric-stars').textContent"), "123");
  assert.equal(await evaluate("document.querySelector('#metric-updated').textContent"), "Unavailable");
  assert.equal(await evaluate("document.querySelector('#metric-issues').textContent"), "—");
  await evaluate("window.releaseTree()");
  await until(ready);
  assert.equal(await evaluate("document.querySelector('#results').dataset.state"), "partial");
  assert.equal(await evaluate("document.querySelector('#metric-issues').textContent"), "Unavailable");
  assert.match(await evaluate("document.querySelector('#metadata-note').textContent"), /last updated/);
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.check-status'), (item) => item.dataset.status)"),
    ["missing", "unknown", "missing", "missing", "missing"]);
  assert.equal(await evaluate("document.querySelector('#recommendations-list').children.length"), 4);

  for (const width of [320, 390, 401, 414, 430]) {
    await call("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: true });
    const layout = await evaluate(`(() => {
      const root = document.documentElement;
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("#metric-issues"));
      return { overflow: root.scrollWidth > root.clientWidth, lines: range.getClientRects().length, inputFont: parseFloat(getComputedStyle(document.querySelector("#repo-input")).fontSize) };
    })()`);
    assert.deepEqual(layout, { overflow: false, lines: 1, inputFont: 16 }, `Viewport width ${width}`);
  }

  await evaluate("window.rateLimited = true; document.querySelector('[data-example]').click()");
  await until(ready);
  assert.match(await evaluate("document.querySelector('#form-error').textContent"), /limit was reached/);
  await call("Page.reload");
  await until(() => evaluate("window.apiCalls === 0 && document.querySelector('#analyze-button')?.disabled === false"));
  await evaluate("document.querySelector('[data-example]').click()");
  await until(ready);
  assert.equal(await evaluate("window.apiCalls"), 0);
  assert.match(await evaluate("document.querySelector('#form-error').textContent"), /limit was reached/);
});
