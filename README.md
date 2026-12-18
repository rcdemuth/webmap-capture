# webmap-capture

Opens public map viewers in a headless browser, centers each on a point at a scale that shows at least a requested ground area, and saves the views as one PDF (letter landscape, 0.5 in margins, one viewer per page).

It runs only when started through the GitHub API (`workflow_dispatch`); nothing runs on a schedule or on pushes.

## What is public and what isn't

This repository is public, so its run history and run files are too. To keep requests private:

- **Requests are encrypted.** The job (center point, area, viewer list) arrives as one encrypted string. Only a run with the `WEBMAP_KEY` secret can read it.
- **Results are encrypted.** The PDF, or an error message, is encrypted before it is stored on the run (`out/result.enc` or `out/error.enc`), kept at most 1 day, and deleted by the requester after download.
- **Logs show no location.** They record only steps such as "page 1 of 2 captured".
- **Run names are random request IDs.**
- **Only accounts with write access can start a run.** The workflow token can only read the repository.

Encryption (`src/crypto.js`) uses only HMAC, so Apps Script can do the same without an AES library: an HMAC-SHA512 keystream and an HMAC-SHA256 tag (encrypt-then-MAC), keys derived from `WEBMAP_KEY`.

## Setup

1. **Repository secret `WEBMAP_KEY`:** a random string of at least 32 characters (Settings > Secrets and variables > Actions). The requester stores the same value.
2. **Requester token:** a fine-grained personal access token limited to this repository, with **Actions: Read and write**. That's enough to start runs, read their status, download the result and delete the run.

## Job format (before encryption)

```json
{ "maps": ["cpn", "lrp"], "lat": 39.629526, "lon": -79.955896, "widthMi": 20.95, "heightMi": 11.5 }
```

- `maps`: viewer keys from `src/viewers.js`, in page order.
- `lat`, `lon`: WGS 84 center.
- `widthMi`, `heightMi`: minimum ground area to show. The capture fails rather than showing less, or showing it off center.

## Starting a run and getting the result

1. `POST /repos/{owner}/webmap-capture/actions/workflows/capture.yml/dispatches` with `{"ref":"main","inputs":{"request":"<random id>","job":"<encrypted job>"}}`.
2. Find the run whose name is the request ID (`GET .../actions/runs?event=workflow_dispatch`), and wait for `status: completed`.
3. Download the `result` artifact (a zip holding `result.enc` or `error.enc`) and decrypt it.
4. Delete the run (`DELETE .../actions/runs/{id}`), which removes its log and files.

## How each viewer is set

- **Experience Builder viewers:** the map is centered from the URL, then set to the exact scale through the page's own map view. Layer visibility and the disclaimer are handled as listed in `src/viewers.js`.
- **The dashboard:** it allows whole zoom levels only. The script tries 4:3 windows (1600x1200, 1800x1350, 2000x1500) with the side panels dragged narrow. It picks the closest zoom level that still shows the whole area, uses the smallest window that reaches that level, and gives any width the map doesn't need back to the panels.
- **Before each screenshot:** the script reads back the map's real extent and stops if the view is off center or smaller than requested.

## Local testing

```bash
npm ci && npx playwright install chromium
export WEBMAP_KEY=<at least 32 characters>
export JOB=$(node tools/encrypt-job.js '{"maps":["lrh408"],"lat":38.4135,"lon":-82.3612,"widthMi":20.95,"heightMi":11.5}')
npm run capture
node tools/decrypt-result.js out/result.enc out/test.pdf
npm test
```
