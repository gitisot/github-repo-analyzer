import { AnalysisError, CHECKS, createAnalyzer, inspectTree } from "./analyzer.mjs";

const $ = (id) => document.getElementById(id);
const form = $("analyze-form");
const input = $("repo-input");
const analyzeButton = $("analyze-button");
const examples = [...document.querySelectorAll("[data-example]")];
const results = $("results");
const overviewStatus = $("overview-status");
let storage;
try {
  storage = localStorage;
} catch {}
const analyze = createAnalyzer({ storage });
const emptyChecks = inspectTree(null).checks;
const numbers = new Intl.NumberFormat("en");
const dates = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

function icon(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  const use = document.createElementNS(namespace, "use");
  svg.classList.add("icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function setNote(id, message) {
  const note = $(id);
  note.hidden = !message;
  note.textContent = message ?? "";
}

function setStatus(state, label) {
  overviewStatus.dataset.state = state;
  overviewStatus.textContent = label;
  results.dataset.state = state;
}

function renderChecks(checks, placeholder) {
  const labels = { found: "Found", missing: "Not found", unknown: "Unverified" };
  const rows = CHECKS.map((check, index) => {
    const { status, path, reason } = checks[index];
    const row = element("li", "check-row");
    const badge = element("span", "check-icon");
    badge.append(icon(check.icon));
    const text = element("div", "check-text");
    const detail = reason ? `${reason} (${path})` : path ?? check.detail;
    text.append(element("strong", null, check.title), element("small", null, detail));
    const label = status === "missing" && check.id === "tests" ? "Not detected" : labels[status];
    const statusBadge = element("span", "check-status", placeholder ?? label);
    statusBadge.dataset.status = placeholder ? "pending" : status;
    row.append(badge, text, statusBadge);
    return row;
  });
  $("checks-list").replaceChildren(...rows);
}

function renderRecommendations(recommendations, message) {
  const list = $("recommendations-list");
  list.replaceChildren(...recommendations.map(({ suggestion, advice }) => {
    const item = element("li");
    item.append(element("h3", null, suggestion), element("p", null, advice));
    return item;
  }));
  list.hidden = recommendations.length === 0;
  $("recommendations-empty").hidden = !list.hidden;
  $("recommendations-message").textContent = message;
}

function formatCount(value) {
  return value == null ? "Unavailable" : numbers.format(value);
}

function setMetric(id, value) {
  const metric = $(`metric-${id}`);
  metric.textContent = value ?? "—";
  metric.toggleAttribute("data-metric-message", value === "Unavailable" || value === "Disabled");
  metric.removeAttribute("title");
}

function resetResults(message, checkLabel) {
  $("repository-card").hidden = true;
  $("branch-label").hidden = true;
  setNote("issues-note");
  setNote("tree-note");
  setNote("metadata-note");
  for (const id of ["stars", "forks", "issues", "language", "license", "updated"]) setMetric(id);
  renderChecks(emptyChecks, checkLabel);
  renderRecommendations([], message);
}

function renderOverview({ repository, url, metrics, unavailable }) {
  setMetric("stars", formatCount(metrics.stars));
  setMetric("forks", formatCount(metrics.forks));
  setMetric("issues", repository.has_issues === false ? "Disabled" : undefined);
  setMetric("language", metrics.language === null ? "Not reported" : metrics.language ?? "Unavailable");
  setMetric("license", metrics.license === null ? "Not identified" : metrics.license?.label ?? "Unavailable");
  setMetric("updated", metrics.updated ? dates.format(new Date(metrics.updated)) : "Unavailable");
  if (metrics.updated) {
    const time = element("time", null, $("metric-updated").textContent);
    time.dateTime = metrics.updated;
    time.title = metrics.updated;
    $("metric-updated").replaceChildren(time);
  }
  if (metrics.license?.name) $("metric-license").title = metrics.license.name;

  $("repository-name").textContent = repository.full_name;
  setNote("repository-description", typeof repository.description === "string" ? repository.description : undefined);
  $("repository-link").href = url;
  $("repository-card").hidden = false;
  setNote("branch-label", typeof repository.default_branch === "string" ? repository.default_branch.trim() : undefined);
  setNote("metadata-note", unavailable.length ? `GitHub did not provide valid values for ${unavailable.join(", ")}.` : undefined);
  setStatus("loading", "Checking repository data");
  $("analysis-status").textContent = `Repository details available for ${repository.full_name}. Additional checks are running.`;
}

function renderAnalysis({ repository, unavailable, openIssues, issuesError, checks, treeError, recommendations }) {
  setMetric("issues", repository.has_issues === false ? "Disabled" : formatCount(openIssues));
  setNote("issues-note", issuesError && `Open issues unavailable. ${issuesError}`);
  setNote("tree-note", treeError && `File check incomplete. ${treeError}`);
  renderChecks(checks);
  const unverifiedFiles = Boolean(treeError || checks.some(({ status }) => status === "unknown"));
  renderRecommendations(recommendations, unverifiedFiles
    ? "No suggestions from the verified checks. Some files could not be verified."
    : "All five repository file checks found a match.");

  const partial = Boolean(issuesError || unverifiedFiles || unavailable.length);
  setStatus(partial ? "partial" : "complete", partial ? "Partial results" : "Analysis complete");
  $("analysis-status").textContent = partial
    ? `Partial analysis available for ${repository.full_name}. Review the notes in the results.`
    : `Analysis complete for ${repository.full_name}. ${recommendations.length} recommendations.`;
}

function setLoading(loading) {
  analyzeButton.disabled = loading;
  input.readOnly = loading;
  for (const example of examples) example.disabled = loading;
  form.dataset.loading = String(loading);
  $("analyze-label").textContent = loading ? "Analyzing" : "Analyze";
  analyzeButton.querySelector(".button-arrow").toggleAttribute("hidden", loading);
  analyzeButton.querySelector(".spinner").hidden = !loading;
  results.setAttribute("aria-busy", String(loading));
}

function clearError() {
  input.removeAttribute("aria-invalid");
  input.removeAttribute("aria-describedby");
  setNote("form-error");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (form.dataset.loading === "true") return;

  clearError();
  setLoading(true);
  setStatus("loading", "Analyzing repository");
  resetResults("Checking the default branch for project files…", "Checking");
  $("analysis-status").textContent = "Analyzing repository.";

  try {
    renderAnalysis(await analyze(input.value, { onMetadata: renderOverview }));
  } catch (error) {
    const invalid = error?.code === "invalid-url";
    if (invalid) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", "form-error");
    }
    setNote("form-error", error instanceof AnalysisError ? error.message : "Something went wrong. Try again in a moment.");
    resetResults("Analyze a repository to see suggestions based on its files.", "Pending");
    setStatus("error", "Analysis unavailable");
    $("analysis-status").textContent = "";
    if (invalid) input.focus();
  } finally {
    setLoading(false);
  }
});

input.addEventListener("input", clearError);
for (const example of examples) {
  example.addEventListener("click", () => {
    input.value = `https://github.com/${example.dataset.example}`;
    form.requestSubmit();
  });
}

const root = document.documentElement;
const themeToggle = $("theme-toggle");
const systemTheme = matchMedia("(prefers-color-scheme: dark)");

function syncTheme() {
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : systemTheme.matches;
  themeToggle.setAttribute("aria-pressed", String(dark));
}

themeToggle.addEventListener("click", () => {
  const theme = themeToggle.getAttribute("aria-pressed") === "true" ? "light" : "dark";
  root.dataset.theme = theme;
  try {
    localStorage.setItem("repo-analyzer-theme", theme);
  } catch {}
  syncTheme();
});
systemTheme.addEventListener("change", syncTheme);
syncTheme();
themeToggle.disabled = false;

setStatus("idle", "Awaiting analysis");
resetResults("Analyze a repository to see suggestions based on its files.", "Pending");
setLoading(false);
