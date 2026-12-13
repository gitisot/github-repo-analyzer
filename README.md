# GitHub Repository Analyzer

[![CI](https://github.com/gitisot/github-repo-analyzer/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/gitisot/github-repo-analyzer/actions/workflows/ci.yml)

GitHub Repository Analyzer is a static web app for reviewing public GitHub repositories. It retrieves live data directly from the GitHub REST API and runs in the browser with HTML, CSS, and JavaScript. It requires no API key, backend, build step, or third-party dependency.

## Run locally

Use Node.js 22 or later to serve the files from the repository root.

```sh
node scripts/serve.mjs
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000) and enter a link such as `https://github.com/vitejs/vite` or the shorthand `vitejs/vite`. The example buttons start an analysis with one click. The theme follows your system preference until you change it with the header control.

## What the analyzer checks

| Result | Source and scope |
| --- | --- |
| Stars, forks, primary language, license, last updated | GitHub repository metadata. Last updated uses the repository’s `updated_at` field and displays the date in UTC. |
| Open issues | GitHub issue search filtered to open issues for the repository. Pull requests are excluded. The count depends on GitHub’s search index. |
| README, CONTRIBUTING.md, SECURITY.md | Recognized file names in the root, `.github/`, or `docs/` on the default branch. README and CONTRIBUTING accept conventional document extensions. The security check looks for `SECURITY.md`. |
| Test files | Common test filenames. Source files with ambiguous names in test directories are marked unverified. The check identifies file paths and cannot measure coverage or confirm that tests pass. |
| GitHub Actions | YAML files directly in `.github/workflows/` on the default branch. |

Verified repository details appear while the remaining checks run. Invalid or absent metrics are marked **Unavailable**. The checks cover files in the repository itself. Organization-wide default community health files may exist outside this scope. A complete file list can support a **Not found** or **Not detected** result and a recommendation. A truncated file list can still confirm visible matches. Unmatched checks in a truncated, invalid, or inaccessible response, ambiguous test candidates, and unresolved symbolic links are **Unverified** and produce no suggestions.

An analysis uses up to three requests. GitHub’s unauthenticated core limit is 60 requests per hour per IP address, and unauthenticated issue search has a separate limit of 10 requests per minute. When a limit is reached, the app shows when you can retry and displays any verified data from that analysis. If local storage is available, the cooldown survives a reload. [REST API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) · [Issue search limits](https://docs.github.com/en/rest/search/search#rate-limit)

## Run the automated tests

```sh
node --test
```

The tests use Node’s built-in runner and mocked API responses. They cover URL validation, file detection, partial and failed API responses, issue counts, timeout handling, and rate-limit recovery. The privacy test checks the Git identities reported by the local checkout. The tests can run offline.

Set `BROWSER_PATH` to the full path of an installed Chromium-based browser executable and rerun `node --test` to include the mobile layout and browser integration test. It uses a temporary browser profile and a local server with mocked API responses.

## Publish with GitHub Pages

In the repository’s **Settings → Pages**, choose **Deploy from a branch**, then select the branch that contains the application and **/(root)**. The app uses relative asset URLs and includes a `.nojekyll` file so Pages serves it as a static site, including under a project subpath. [GitHub Pages publishing instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
