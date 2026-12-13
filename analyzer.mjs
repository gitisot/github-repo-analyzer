const API = "https://api.github.com";
const OWNER = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const REPO = /^[a-z0-9_.-]{1,100}$/i;
const RETRY_DELAY = 60_000;
const REQUEST_TIMEOUT = 12_000;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const DOCUMENT_EXTENSION = "(?:md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext|txt|rst|adoc|asciidoc|asc|textile|rdoc|org|creole|mediawiki|wiki|pod)";
const README_NAME = new RegExp(`^readme(?:\\.${DOCUMENT_EXTENSION})?$`, "i");
const CONTRIBUTING_NAME = new RegExp(`^contributing(?:\\.${DOCUMENT_EXTENSION})?$`, "i");
const TEST_DIRECTORY = /^(?:tests?|__tests__|spec|e2e|cypress|testthat)$/;
const EXCLUDED_TEST_DIRECTORY = /^(?:node_modules|vendor|fixtures|__fixtures__|__snapshots__)$/;
const TEST_SUPPORT_DIRECTORY = /^(?:support|helpers?)$/;
const TEST_SOURCE = /\.(?:[cm]?[jt]sx?|py|rb|go|java|kt|cs|fs|cpp|cc|c|rs|swift|php|scala|sh|dart|r|exs|lua)$/;
const TEST_HELPER = /^(?:__init__|conftest|setup|teardown|index|helpers?|utils?|config)(?:\.[^.]+)+$/;
const TREE_MODES = new Map([
  ["blob", ["100644", "100755", "120000"]],
  ["tree", ["040000"]],
  ["commit", ["160000"]],
]);

export class AnalysisError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = "AnalysisError";
    this.code = code;
    this.status = status;
  }
}

function validRepository(owner, repo) {
  return OWNER.test(owner) && REPO.test(repo) && repo !== "." && repo !== "..";
}

export function parseRepository(input) {
  const value = input.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/i;
  const shorthand = /^([^/]+)\/([^/]+)\/?$/;
  const match = value.match(url) ?? value.match(shorthand);
  const owner = match?.[1] ?? "";
  const repo = (match?.[2] ?? "").replace(/\.git$/i, "");

  if (!validRepository(owner, repo)) {
    throw new AnalysisError("invalid-url", "Enter a GitHub repository link like github.com/owner/repository.");
  }

  return { owner, repo };
}

function projectFile(path, filename) {
  const parts = path.toLowerCase().split("/");
  const file = parts.pop();
  const validLocation = parts.length === 0 || (parts.length === 1 && [".github", "docs"].includes(parts[0]));
  return validLocation && filename.test(file);
}

function testFileEvidence(path) {
  const [filename, ...folders] = path.split("/").reverse();
  const file = filename.toLowerCase();
  const directories = folders.map((folder) => folder.toLowerCase());
  if (!TEST_SOURCE.test(file) || directories.some((folder) => EXCLUDED_TEST_DIRECTORY.test(folder))) {
    return "none";
  }

  const namedTest = /^(?:(?:test|spec)(?:[-_.].+)?\.[cm]?[jt]sx?|.+[._](?:test|spec)\.[cm]?[jt]sx?)$/.test(file)
    || /^(?:test_.+\.py|.+_test\.(?:py|go|rb|dart|exs)|.+_spec\.rb)$/.test(file)
    || /(?:^Test[A-Z].*\.java$|(?:Tests?|TestCase)\.(?:java|kt|cs|swift|php)$|IT\.java$)/.test(filename);
  if (namedTest) return "found";
  if (TEST_HELPER.test(file) || directories.some((folder) => TEST_SUPPORT_DIRECTORY.test(folder))) return "none";
  if (directories[0] === "tests" && file.endsWith(".rs")) return "found";
  return directories.some((folder) => TEST_DIRECTORY.test(folder)) ? "candidate" : "none";
}

export const CHECKS = [
  {
    id: "readme", title: "README", detail: "Project documentation", icon: "book",
    matches: (path) => projectFile(path, README_NAME),
    suggestion: "Add a README", advice: "Explain what the project does and include installation steps and a usage example.",
  },
  {
    id: "tests", title: "Test files", detail: "Common test files and directories", icon: "flask",
    matches: (path) => testFileEvidence(path) === "found",
    candidate: (path) => testFileEvidence(path) === "candidate",
    suggestion: "Make tests easy to find", advice: "Add tests for key behavior or place existing tests in a conventional path such as tests/.",
  },
  {
    id: "actions", title: "GitHub Actions", detail: "Workflows in .github/workflows", icon: "workflow",
    matches: (path) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path),
    suggestion: "Set up a GitHub Actions workflow", advice: "Run the project’s tests or build automatically on pull requests.",
  },
  {
    id: "contributing", title: "CONTRIBUTING.md", detail: "Contributor guidelines", icon: "users",
    matches: (path) => projectFile(path, CONTRIBUTING_NAME),
    suggestion: "Document how to contribute", advice: "Describe local setup, how to report issues, and what to include in a pull request.",
  },
  {
    id: "security", title: "SECURITY.md", detail: "Vulnerability reporting policy", icon: "shield",
    matches: (path) => projectFile(path, /^security\.md$/i),
    suggestion: "Publish a security policy", advice: "List supported versions and give users a private way to report vulnerabilities.",
  },
];

export function inspectTree(payload) {
  const entries = Array.isArray(payload?.tree) ? payload.tree : [];
  const validEntry = (entry) => typeof entry?.path === "string" && entry.path.length > 0
    && TREE_MODES.get(entry.type)?.includes(entry.mode);
  const complete = Array.isArray(payload?.tree) && payload.truncated === false && entries.every(validEntry);
  const files = entries.filter((entry) => validEntry(entry) && entry.type === "blob");
  const checks = CHECKS.map(({ id, matches, candidate }) => {
    const file = files.find(({ path, mode }) => mode !== "120000" && matches(path));
    if (file) return { id, path: file.path, status: "found" };

    const symlink = files.find(({ path, mode }) => mode === "120000" && matches(path));
    if (symlink) return { id, path: symlink.path, status: "unknown", reason: "Symbolic link target unverified" };

    const possibleFile = candidate && files.find(({ path }) => candidate(path));
    if (possibleFile) return { id, path: possibleFile.path, status: "unknown", reason: "Test filename unverified" };
    return { id, status: complete ? "missing" : "unknown" };
  });

  return { checks, complete };
}

function rateLimitError(retryAt) {
  const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(retryAt);
  return new AnalysisError("rate-limit", `GitHub’s request limit was reached. Try again after ${time}.`);
}

function retryAfterTime(headers, now) {
  const value = headers.get("retry-after");
  if (!value) return 0;
  return /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value) || 0;
}

function validTimestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_TIMESTAMP;
}

function stringValue(value) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function countValue(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function updatedAtValue(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return;
  const date = new Date(value);
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19)) {
    return date.toISOString();
  }
}

function licenseValue(license) {
  if (license === null) return null;
  const spdx = stringValue(license?.spdx_id);
  const name = stringValue(license?.name);
  const label = spdx && spdx !== "NOASSERTION" && /^[a-z0-9][a-z0-9.+-]*$/i.test(spdx) ? spdx : name;
  if (label) return { label, name };
}

function repositoryMetrics(repository) {
  const metrics = {
    stars: countValue(repository.stargazers_count),
    forks: countValue(repository.forks_count),
    language: repository.language === null ? null : stringValue(repository.language),
    license: licenseValue(repository.license),
    updated: updatedAtValue(repository.updated_at),
  };
  const labels = { stars: "stars", forks: "forks", language: "language", license: "license", updated: "last updated" };
  const unavailable = Object.keys(labels).filter((key) => metrics[key] === undefined).map((key) => labels[key]);
  return { metrics, unavailable };
}

function repositoryPath(owner, repo) {
  return [owner, repo].map(encodeURIComponent).join("/");
}

export function createAnalyzer({ fetcher = globalThis.fetch, now = Date.now, storage } = {}) {
  const cooldown = { core: 0, search: 0, all: 0 };

  function cooldownUntil(bucket) {
    try {
      const saved = Number(storage?.getItem(`repo-analyzer-cooldown-${bucket}`));
      if (validTimestamp(saved)) return Math.max(cooldown[bucket], saved);
    } catch {}
    return cooldown[bucket];
  }

  function saveCooldown(bucket, retryAt) {
    const until = Math.max(cooldownUntil(bucket), retryAt);
    cooldown[bucket] = until;
    try {
      storage?.setItem(`repo-analyzer-cooldown-${bucket}`, String(until));
    } catch {}
    return until;
  }

  async function request(path, bucket = "core") {
    const blockedUntil = Math.max(cooldownUntil(bucket), cooldownUntil("all"));
    if (blockedUntil > now()) throw rateLimitError(blockedUntil);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    let response;
    let data;
    let exhausted = false;
    try {
      response = await fetcher(`${API}${path}`, {
        credentials: "omit",
        headers: { Accept: "application/vnd.github+json" },
        signal: controller.signal,
      });
      const receivedAt = now();
      exhausted = response.headers.get("x-ratelimit-remaining") === "0";
      const resetAt = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      if (exhausted) {
        saveCooldown(bucket, validTimestamp(resetAt) && resetAt > receivedAt ? resetAt : receivedAt + RETRY_DELAY);
      }
      data = await response.json();
    } catch (error) {
      if (controller.signal.aborted || error?.name === "TimeoutError") {
        throw new AnalysisError("timeout", "GitHub took too long to respond. Try again in a moment.");
      }
      if (!response) {
        throw new AnalysisError("network", "Could not reach GitHub. Check your connection and try again.");
      }
      if (response.ok) {
        throw new AnalysisError("response", "GitHub returned an unreadable response. Try again in a moment.");
      }
    } finally {
      clearTimeout(timer);
    }

    if (response.ok) return data;

    const { status, headers } = response;
    const receivedAt = now();
    const retryAfter = retryAfterTime(headers, receivedAt);
    const retryAt = validTimestamp(retryAfter) ? retryAfter : 0;
    const secondary = /secondary rate limit|abuse detection/i.test(data?.message ?? "");
    const limited = status === 429 || (status === 403 && (exhausted || retryAt || secondary || /rate limit/i.test(data?.message ?? "")));
    if (limited) {
      const key = !exhausted || secondary ? "all" : bucket;
      const retryUntil = Math.max(cooldownUntil(bucket), retryAt);
      const until = saveCooldown(key, retryUntil > receivedAt ? retryUntil : receivedAt + RETRY_DELAY);
      throw rateLimitError(until);
    }

    if (status === 404) {
      throw new AnalysisError("not-found", "GitHub could not find the resource or it is private.", status);
    }
    if (status === 403 || status === 451) {
      throw new AnalysisError("forbidden", "GitHub denied access to this resource.", status);
    }
    throw new AnalysisError("github", `GitHub returned HTTP ${status}. Try again in a moment.`, status);
  }

  return async function analyze(input, { onMetadata } = {}) {
    const { owner, repo } = parseRepository(input);
    const repository = await request(`/repos/${repositoryPath(owner, repo)}`);
    const name = typeof repository?.full_name === "string" ? repository.full_name.split("/") : [];
    if (name.length !== 2 || !validRepository(...name)) {
      throw new AnalysisError("response", "GitHub returned incomplete repository details. Try again in a moment.");
    }

    const overview = {
      repository,
      url: `https://github.com/${repositoryPath(...name)}`,
      ...repositoryMetrics(repository),
    };
    onMetadata?.(overview);

    let treeError;
    let audit = inspectTree(null);
    if (stringValue(repository.default_branch)) {
      try {
        const branch = encodeURIComponent(repository.default_branch);
        const tree = await request(`/repos/${repositoryPath(...name)}/git/trees/${branch}?recursive=1`);
        audit = inspectTree(tree);
        if (!audit.complete) {
          treeError = tree?.truncated === true
            ? "GitHub returned a partial file list. Checks without a match are unverified."
            : "GitHub returned an incomplete file response. Checks without a match are unverified.";
        }
      } catch (error) {
        treeError = error.status === 409
          ? "GitHub could not provide the file tree. The repository may have no commits yet."
          : error.message;
      }
    } else {
      treeError = "GitHub did not report a default branch to inspect.";
    }

    let openIssues = null;
    let issuesError;
    if (repository.has_issues !== false) {
      try {
        const query = new URLSearchParams({ q: `repo:${name.join("/")} is:issue is:open`, per_page: "1" });
        const result = await request(`/search/issues?${query}`, "search");
        if (result?.incomplete_results === false && countValue(result.total_count) !== undefined) {
          openIssues = result.total_count;
        } else {
          issuesError = "GitHub did not return a complete open issue count.";
        }
      } catch (error) {
        issuesError = error.message;
      }
    }

    return {
      ...overview,
      openIssues,
      issuesError,
      checks: audit.checks,
      treeError,
      recommendations: CHECKS.filter(({ id }) => audit.checks.some((check) => check.id === id && check.status === "missing")),
    };
  };
}
