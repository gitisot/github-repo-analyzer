import assert from "node:assert/strict";
import test from "node:test";
import { createAnalyzer, inspectTree, parseRepository } from "../analyzer.mjs";

const repo = {
  full_name: "sample/project",
  default_branch: "main",
  has_issues: true,
  stargazers_count: 42,
  forks_count: 3,
  open_issues_count: 20,
  language: "JavaScript",
  license: { spdx_id: "MIT" },
  updated_at: "2025-05-01T11:22:00Z",
};

const emptyTree = { truncated: false, tree: [] };
const issues = { total_count: 2, incomplete_results: false };
const file = (path) => ({ type: "blob", mode: "100644", path });
const json = (body, options) => Response.json(body, options);

function mockAnalyzer(responses, options) {
  const requests = [];
  const analyze = createAnalyzer({
    ...options,
    fetcher: async (url, init) => {
      requests.push({ url: new URL(url), init });
      const response = responses.shift();
      if (response instanceof Error) throw response;
      assert.ok(response, `Unexpected request to ${url}`);
      return response;
    },
  });
  return { analyze, requests };
}

test("accepts GitHub URLs, clone suffixes, and owner/repository shorthand", () => {
  for (const input of [
    "  https://github.com/Some-Org/my.repo  ",
    "https://www.github.com/Some-Org/my.repo.git/",
    "http://github.com/Some-Org/my.repo/?tab=readme#examples",
    "github.com/Some-Org/my.repo",
    "Some-Org/my.repo",
  ]) assert.deepEqual(parseRepository(input), { owner: "Some-Org", repo: "my.repo" });
});

test("rejects invalid links without calling GitHub", async () => {
  const { analyze, requests } = mockAnalyzer([]);
  for (const input of [
    "", "github.com/owner", "https://example.com/owner/repo", "https://github.com.example.com/owner/repo",
    "https://github.com/owner/repo/issues", "https://user@github.com/owner/repo", "https://github.com/owner/..",
    "https://github.com/owner/foo%2Fbar", "https://github.com:8080/owner/repo", "owner/repo bad",
  ]) {
    await assert.rejects(analyze(input), { code: "invalid-url" });
  }
  assert.equal(requests.length, 0);
});

test("finds the five checks across common locations and formats", () => {
  const paths = [
    "docs/readme.rst",
    "modules/core/engine_test.go",
    ".github/workflows/build.yaml",
    ".github/Contributing.md",
    "SECURITY.md",
  ];
  const result = inspectTree({ truncated: false, tree: paths.map(file) });
  assert.equal(result.complete, true);
  assert.deepEqual(result.checks.map(({ path }) => path), paths);
  assert.ok(result.checks.every(({ status }) => status === "found"));
});

test("requires file evidence in the right location and ignores fixtures", () => {
  const tree = [
    { type: "tree", mode: "040000", path: "README.md" },
    { type: "commit", mode: "160000", path: "SECURITY.md" },
    file("packages/a/CONTRIBUTING.md"),
    file(".github/workflows/build.yml.example"),
    file(".github/workflows/nested/build.yml"),
    file("tests/README.md"),
    file("tests/conftest.py"),
    file("node_modules/pkg/pkg.test.js"),
    file("src/Contest.java"),
  ];
  const result = inspectTree({ truncated: false, tree });
  assert.ok(result.checks.every(({ status }) => status === "missing"));
});

test("detects common JavaScript, Python, Java, and test-directory conventions", () => {
  for (const path of ["src/clock.spec.ts", "test_clock.py", "src/ClockTest.java", "test/integration/RoutingTests.cs", "test.js", "src/helpers/setup.test.js", "tests/routing.rs"]) {
    const result = inspectTree({ truncated: false, tree: [file(path)] });
    assert.equal(result.checks.find(({ id }) => id === "tests").path, path);
  }
});

test("does not accept backup documents, templates, or known test helpers as project files", () => {
  const tree = ["README.bak", "CONTRIBUTING.old", "SECURITY.md.template", "tests/helpers.js", "cypress/support/e2e.js"].map(file);
  assert.ok(inspectTree({ truncated: false, tree }).checks.every(({ status }) => status === "missing"));
});

test("marks ambiguous test sources and indirect file matches as unverified without recommendations", async () => {
  const tree = [file("tests/routing.cs"), { ...file("SECURITY.md"), mode: "120000" }];
  const { analyze } = mockAnalyzer([json(repo), json({ ...emptyTree, tree }), json(issues)]);
  const result = await analyze("sample/project");
  assert.equal(result.treeError, undefined);
  assert.equal(result.checks.find(({ id }) => id === "tests").status, "unknown");
  assert.equal(result.checks.find(({ id }) => id === "security").status, "unknown");
  assert.deepEqual(result.recommendations.map(({ id }) => id), ["readme", "actions", "contributing"]);
});

test("prefers a direct match when a candidate or link is also present", () => {
  const tree = [
    file("tests/routing.cs"), file("tests/routing.test.js"),
    { ...file("SECURITY.md"), mode: "120000" }, { ...file("docs/SECURITY.md"), mode: "100644" },
  ];
  const result = inspectTree({ truncated: false, tree });
  assert.equal(result.checks.find(({ id }) => id === "tests").path, "tests/routing.test.js");
  assert.equal(result.checks.find(({ id }) => id === "security").path, "docs/SECURITY.md");
});

test("keeps positive matches from partial trees and treats unmatched paths as unknown", () => {
  for (const payload of [
    { truncated: true, tree: [file("README.md")] },
    { tree: [file("README.md")] },
    { truncated: false, tree: [file("README.md"), { path: "missing-type" }] },
    { truncated: false, tree: [file("README.md"), { type: "blob", path: "SECURITY.md" }] },
  ]) {
    const result = inspectTree(payload);
    assert.equal(result.complete, false);
    assert.deepEqual(result.checks.map(({ status }) => status), ["found", "unknown", "unknown", "unknown", "unknown"]);
  }
});

test("uses canonical repository details and excludes pull requests from open issues", async () => {
  const canonical = { ...repo, full_name: "Renamed/repository", default_branch: "release/stable" };
  const { analyze, requests } = mockAnalyzer([
    json(canonical), json({ ...emptyTree, tree: [file("README.md")] }), json(issues),
  ]);
  const result = await analyze("https://github.com/old/project");
  assert.deepEqual(result.repository, canonical);
  assert.equal(result.url, "https://github.com/Renamed/repository");
  assert.equal(result.openIssues, 2);
  assert.equal(result.treeError, undefined);
  assert.deepEqual(result.recommendations.map(({ id }) => id), ["tests", "actions", "contributing", "security"]);
  assert.equal(requests[0].url.href, "https://api.github.com/repos/old/project");
  assert.equal(requests[1].url.pathname, "/repos/Renamed/repository/git/trees/release%2Fstable");
  assert.equal(requests[1].url.searchParams.get("recursive"), "1");
  assert.equal(requests[2].url.pathname, "/search/issues");
  assert.equal(requests[2].url.searchParams.get("q"), "repo:Renamed/repository is:issue is:open");
  for (const { init } of requests) assert.equal(init.credentials, "omit");
});

test("keeps zero as a verified open issue count", async () => {
  const { analyze } = mockAnalyzer([json(repo), json(emptyTree), json({ ...issues, total_count: 0 })]);
  assert.equal((await analyze("sample/project")).openIssues, 0);
});

test("reports malformed and missing repository metrics separately from a verified issue count", async () => {
  const { analyze } = mockAnalyzer([
    json({ ...repo, stargazers_count: -1, forks_count: undefined, language: {}, license: {}, updated_at: 0 }),
    json(emptyTree), json({ ...issues, total_count: 0 }),
  ]);
  const result = await analyze("sample/project");
  assert.deepEqual(result.unavailable, ["stars", "forks", "language", "license", "last updated"]);
  assert.ok(Object.values(result.metrics).every((value) => value === undefined));
  assert.equal(result.openIssues, 0);
});

test("preserves verified nulls and zero counts while rejecting normalized invalid dates", async () => {
  const { analyze } = mockAnalyzer([
    json({ ...repo, stargazers_count: 0, forks_count: 0, language: null, license: null, updated_at: "2025-02-30T11:22:00Z" }),
    json(emptyTree), json(issues),
  ]);
  const result = await analyze("sample/project");
  assert.deepEqual(result.metrics, { stars: 0, forks: 0, language: null, license: null, updated: undefined });
  assert.deepEqual(result.unavailable, ["last updated"]);
});

test("reports verified metadata before starting the optional file and issue requests", async () => {
  const received = Promise.withResolvers();
  const tree = Promise.withResolvers();
  const events = [];
  const analyze = createAnalyzer({
    fetcher: async (url) => {
      const path = new URL(url).pathname;
      events.push(path);
      if (path.includes("/git/trees/")) return tree.promise;
      if (path === "/search/issues") return json(issues);
      return json(repo);
    },
  });
  const analysis = analyze("sample/project", {
    onMetadata(overview) {
      events.push("metadata");
      received.resolve(overview);
    },
  });
  const overview = await received.promise;
  assert.equal(overview.metrics.stars, 42);
  assert.equal(overview.metrics.updated, "2025-05-01T11:22:00.000Z");
  assert.deepEqual(overview.unavailable, []);
  assert.deepEqual(events, ["/repos/sample/project", "metadata", "/repos/sample/project/git/trees/main"]);
  tree.resolve(json(emptyTree));
  assert.equal((await analysis).openIssues, 2);
});

test("retains metadata and makes no recommendations for incomplete file trees", async () => {
  for (const tree of [
    json({ truncated: true, tree: [file("README.md")] }),
    json({ message: "Not Found" }, { status: 404 }),
    json({ message: "Git Repository is empty." }, { status: 409 }),
    new TypeError("Failed to fetch"),
  ]) {
    const { analyze } = mockAnalyzer([json(repo), tree, json(issues)]);
    const result = await analyze("sample/project");
    assert.equal(result.repository.stargazers_count, 42);
    assert.ok(result.treeError);
    assert.ok(result.checks.some(({ status }) => status === "unknown"));
    assert.ok(result.checks.every(({ status }) => status !== "missing"));
    assert.deepEqual(result.recommendations, []);
  }
});

test("does not infer missing files when no default branch is available", async () => {
  const { analyze, requests } = mockAnalyzer([json({ ...repo, default_branch: null }), json(issues)]);
  const result = await analyze("sample/project");
  assert.equal(requests.length, 2);
  assert.match(result.treeError, /default branch/);
  assert.deepEqual(result.recommendations, []);
});

test("keeps incomplete or failed issue searches unavailable", async () => {
  for (const response of [
    json({ ...issues, incomplete_results: true }),
    json({ ...issues, total_count: null }),
    json({ message: "Server error" }, { status: 503 }),
  ]) {
    const { analyze } = mockAnalyzer([json(repo), json(emptyTree), response]);
    const result = await analyze("sample/project");
    assert.equal(result.openIssues, null);
    assert.ok(result.issuesError);
    assert.equal(result.recommendations.length, 5);
  }
});

test("skips issue search for repositories with issues disabled", async () => {
  const { analyze, requests } = mockAnalyzer([json({ ...repo, has_issues: false }), json(emptyTree)]);
  const result = await analyze("sample/project");
  assert.equal(requests.length, 2);
  assert.equal(result.openIssues, null);
  assert.equal(result.issuesError, undefined);
});

test("distinguishes repository HTTP, data, timeout, and network errors", async () => {
  const outcomes = [
    [json({}, { status: 404 }), "not-found"],
    [json({}, { status: 403 }), "forbidden"],
    [new Response("Unavailable", { status: 503 }), "github"],
    [new Response("Not JSON"), "response"],
    [json({ full_name: "unexpected" }), "response"],
    [new DOMException("Timed out", "TimeoutError"), "timeout"],
    [new TypeError("Failed to fetch"), "network"],
  ];
  for (const [response, code] of outcomes) {
    const { analyze, requests } = mockAnalyzer([response]);
    await assert.rejects(analyze("sample/project"), { code });
    assert.equal(requests.length, 1);
  }
});

test("honors the primary cooldown through reset and resumes after it", async () => {
  let now = Date.parse("2025-05-01T11:00:00Z");
  const limited = json({ message: "API rate limit exceeded" }, {
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 120) },
  });
  const { analyze, requests } = mockAnalyzer([limited, json(repo), json(emptyTree), json(issues)], { now: () => now });
  await assert.rejects(analyze("sample/project"), { code: "rate-limit" });
  now += 119_000;
  await assert.rejects(analyze("sample/project"), { code: "rate-limit" });
  assert.equal(requests.length, 1);
  now += 1_001;
  assert.equal((await analyze("sample/project")).openIssues, 2);
});

test("keeps the search bucket available when the last core request succeeds", async () => {
  const now = Date.parse("2025-05-01T11:00:00Z");
  const metadata = json(repo, {
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 120) },
  });
  const { analyze, requests } = mockAnalyzer([metadata, json(issues)], { now: () => now });
  const result = await analyze("sample/project");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].url.pathname, "/search/issues");
  assert.equal(result.openIssues, 2);
  assert.match(result.treeError, /request limit/);
  assert.deepEqual(result.recommendations, []);
});

test("blocks all requests during a secondary retry-after cooldown", async () => {
  let now = Date.parse("2025-05-01T11:00:00Z");
  const limited = json({ message: "You have exceeded a secondary rate limit." }, {
    status: 429,
    headers: { "retry-after": "90" },
  });
  const { analyze, requests } = mockAnalyzer([json(repo), limited, json(repo), json(emptyTree), json(issues)], {
    now: () => now,
  });
  const result = await analyze("sample/project");
  assert.equal(requests.length, 2);
  assert.match(result.treeError, /request limit/);
  assert.match(result.issuesError, /request limit/);
  now += 89_000;
  await assert.rejects(analyze("sample/project"), { code: "rate-limit" });
  assert.equal(requests.length, 2);
  now += 1_001;
  assert.equal((await analyze("sample/project")).openIssues, 2);
});

test("honors a persisted 429 cooldown in another analyzer and resumes after reset", async () => {
  let now = Date.parse("2025-05-01T11:00:00Z");
  const values = new Map();
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  const options = { now: () => now, storage };
  const first = mockAnalyzer([json({}, { status: 429, headers: { "retry-after": "90" } })], options);
  await assert.rejects(first.analyze("sample/project"), { code: "rate-limit" });
  const reloaded = mockAnalyzer([json(repo), json(emptyTree), json(issues)], options);
  await assert.rejects(reloaded.analyze("sample/project"), { code: "rate-limit" });
  assert.equal(reloaded.requests.length, 0);
  now += 90_001;
  assert.equal((await reloaded.analyze("sample/project")).openIssues, 2);
});

test("retains a local cooldown when browser storage is blocked", async () => {
  const storage = {
    getItem() { throw new DOMException("Storage blocked", "SecurityError"); },
    setItem() { throw new DOMException("Storage blocked", "SecurityError"); },
  };
  const { analyze, requests } = mockAnalyzer([json({}, { status: 429 })], { storage });
  await assert.rejects(analyze("sample/project"), { code: "rate-limit" });
  await assert.rejects(analyze("sample/project"), { code: "rate-limit" });
  assert.equal(requests.length, 1);
});

test("aborts slow requests with a user-facing timeout error", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const analyze = createAnalyzer({
    fetcher: (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  });
  const rejection = assert.rejects(analyze("sample/project"), { code: "timeout" });
  context.mock.timers.tick(12_000);
  await rejection;
});
