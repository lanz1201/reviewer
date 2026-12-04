# Offline Reviewer

A personal, offline question reviewer. The plan and design notes are in [../docs/07-offline-reviewer-plan.md](../docs/07-offline-reviewer-plan.md).

## Three ways to run it

### 1. Open the file (simplest)
Double-click `index.html`. Everything works offline. You can't install it as an app this way, because browsers only allow that for pages served over http(s).

### 2. Serve it on this computer (installable on desktop)
From this folder:

```sh
python -m http.server 8080
```

Open <http://localhost:8080>, then install it in either of these ways:
- Use the install icon in the address bar (Chrome or Edge), or
- Go to **Settings → App → Install app**.

Once installed:
- It opens in its own window and works with no server running and no internet.
- You can open `.json` question files with it from Explorer: right-click a file, choose **Open with**, then **Reviewer**. Chrome and Edge only.

### 3. Host it (installable on phones)
Phones only install apps from **https** addresses. Upload this folder as-is to any static host:
- GitHub Pages
- Netlify Drop (drag the folder in)
- Cloudflare Pages

After that:
- **Android (Chrome):** open the address, then tap the menu and choose **Install app**, or use **Settings → App → Install app**.
- **iPhone or iPad (Safari):** tap **Share**, then **Add to Home Screen**.

The question files are never uploaded. They stay on each device, inside the browser.

### Hosting on GitHub Pages
Free, https, and the address stays the same every time you update. It takes about 10 minutes the first time.

**Before you start**
- You need a free GitHub account (<https://github.com/signup>).
- On a free account, Pages only works with a **public** repository, so anyone can see the app's code. That's fine: your question files and progress never leave your device and are never uploaded. Just don't add your own question exports to the repository.
- Your site address will be `https://<your-username>.github.io/<repository-name>/`. Pick a repository name you're happy to see there, for example `reviewer`.

#### Option A: in the browser (no tools to install)
1. **Create the repository.** On GitHub, click **+** (top right), then **New repository**.
   - Repository name: `reviewer`
   - Visibility: **Public**
   - Leave "Add a README" **unticked**.
   - Click **Create repository**.
2. **Upload the files.** On the new, empty repository page, click the **uploading an existing file** link.
   - Open the `reviewer` folder on your computer, select **everything inside it** (`index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, `README.md`, and the `fonts`, `icons` and `sample` folders), and drag it all onto the upload area. Chrome and Edge keep the subfolders.
   - Upload what's *inside* the folder, not the `reviewer` folder itself. `index.html` must end up at the top level of the repository.
   - Click **Commit changes**.
3. **Check the upload.** The repository's file list should show `index.html` at the top level, plus `fonts/` and `icons/` folders that contain files. If a folder is missing, use **Add file → Upload files** and drag that folder in again.
4. **Turn on Pages.** Go to **Settings → Pages** (in the left sidebar).
   - Under **Build and deployment**, set **Source** to **Deploy from a branch**.
   - Set **Branch** to **main**, folder **/ (root)**, then click **Save**.
5. **Wait about a minute.** Open the **Actions** tab: when "pages build and deployment" shows a green tick, the site is live. **Settings → Pages** shows the address and a **Visit site** button.
6. **Install it.** Open the address on your phone or computer and follow the **Install Reviewer on this device** card on the Library screen.

#### Option B: with git (if you already use it)
From inside the `reviewer` folder:

```sh
git init -b main
git add .
git commit -m "Offline Reviewer"
git remote add origin https://github.com/<your-username>/reviewer.git
git push -u origin main
```

(Or, with the GitHub CLI: `gh repo create reviewer --public --source . --push`.) Then do steps 4–6 above.

#### Updating the GitHub Pages site
1. Bump `VERSION` in `sw.js` (for example `'v3'` → `'v4'`).
2. Upload the changed files: **Add file → Upload files** in the browser (files with the same name are replaced), then **Commit changes**. Or `git commit -am "Update"` and `git push`.
3. Wait for the green tick under **Actions**. Open copies then show **"A new version is ready" → Reload**. GitHub caches files for up to 10 minutes, so the notice can take a little while to appear.

#### If something's wrong
| What you see | Fix |
|---|---|
| 404 "There isn't a GitHub Pages site here" | Pages isn't on yet, or the first deployment hasn't finished. Check **Settings → Pages** and the **Actions** tab |
| A page showing the README instead of the app | `index.html` isn't at the top level of the repository. Move it (and the other files) out of any subfolder |
| The app loads but has no icons or the default fonts | The `icons/` or `fonts/` folder didn't upload. Upload it again |
| Settings → App is stuck on "Saving an offline copy…" | A file listed in `sw.js` (`ASSETS`) is missing from the repository. Compare the two lists |

**Moving from Netlify:** GitHub Pages is a different address, so your data doesn't carry over. On the Netlify copy, go to **Settings → Your progress → Export**, and **Export** your report list too. Then on the GitHub Pages copy, re-import your question files and **Import** the progress file.

### "There's no Install button"
The Library screen shows an **Install Reviewer on this device** card with the right steps for your browser, and **Settings → App** shows the same. By device:

| Device / browser | How to install |
|---|---|
| iPhone or iPad (Safari, also Chrome) | **Share**, then **Add to Home Screen**. iOS never shows an "Install" button |
| Android, Chrome | Menu **⋮**, then **Install app** (or **Add to Home screen**). An install banner may also appear |
| Android, Samsung Internet | Menu **≡**, then **Add page to**, then **Home screen** |
| Windows or Mac, Chrome / Edge | The install icon at the right end of the address bar, or **Install** on the Library card |
| Mac, Safari | **File**, then **Add to Dock** |
| Firefox on a computer | Can't install web apps. Use Chrome or Edge |

If none of these work, open **Settings → App**. It should say **Offline ready**; if it is stuck on "Saving an offline copy…", the upload is missing files. Drop the whole `reviewer` folder again, not just some of the files inside it.

### Updating a Netlify Drop site
Dropping the folder on the main Netlify Drop page again creates a **new site at a new address**, and your data doesn't follow it. To keep the same address, open your site in Netlify, go to **Deploys**, and drag the folder onto the deploy drop area there. (If Netlify asks you to claim the site with a free account, do it: unclaimed Drop sites can be deleted after a short time.)

## Question file format
The full reference is [`schema.json`](schema.json), and [`sample/handwritten-example.json`](sample/handwritten-example.json) shows every feature. Reviewlution exports work unchanged.

### Smallest file that works
```json
[
  { "stem": "What is 2 + 2?", "choices": ["3", "4"], "answer": "B" }
]
```

### What the importer accepts
- **The file:** a plain array, or an object with the list under `questions` (or `items` / `data`). JSON Lines also works.
- **`stem`** (or `question`): required.
- **`choices`:** at least 2. Each is a plain string, or `{ "text": "…", "id": "…", "rationale": "…", "correct": true }`.
  - A choice without an `id` gets its letter by position: A, B, C…
- **The answer:** the first one present is used.
  1. `correctChoiceIds`
  2. `correctChoiceId`
  3. `answer`
  4. `"correct": true` on the choices

  Each value can be a choice id, a letter (`"B"`, `"A, C"`, `["A", "C"]`) or the exact choice text. More than one correct answer makes the question select-all-that-apply.
- **`id`:** optional.
  - When it's missing, one is made from the stem and choices, so importing the same file again updates the questions instead of duplicating them.
  - When you do give ids, keep each one unique across **all** your files: an id reused for a different question replaces the older one.
- **`rationale`** (or `explanation`): the general explanation shown after answering. Each choice can also have its own `rationale`.
  - After answering, those appear under the general one, marked Correct, Incorrect or Your answer.
  - In Review, Browse and Flashcards they appear beside the choice.
- **Optional:**
  - `subjectName` / `subject`
  - `topicName` / `topic`
  - `tags`
  - `difficulty`: any label
  - `isSata`
  - `lastSeenAt`: on re-import, an older copy doesn't replace a newer one
- **`lockOrder`:** `true` keeps the choices in the written order even with shuffling on. When it's missing, the order is kept automatically if a choice says something like "All of the above", "None of these", "Both A and B" or "Neither A nor B". `false` always allows shuffling.

### The import report
After each import, **Library → Last import** shows:
- What was added, updated and skipped, with the reason for each skip.
- **Ids used for a different question:** which copy was kept and which was dropped.
  - Two copies count as the same question if either the stem or the set of choices still matches. A fixed typo, a new rationale or a corrected key is an update, not a clash.
- **Lookalikes:** questions identical to one already loaded under another id.

### Checking a file while you write it
In VS Code, with the object form, add `"$schema": "../schema.json"` (the path from your file to `schema.json`). You then get autocomplete, descriptions and error underlines:
```json
{ "$schema": "../schema.json", "questions": [ … ] }
```
For plain-array files, map them in VS Code settings instead: `"json.schemas": [{ "fileMatch": ["*questions*.json"], "url": "./reviewer/schema.json" }]`.

## Formatting rationales
Rationales (the general one and each choice's) support Markdown and simple HTML. In JSON, a line break is written `\n`.

| Write | Shows as |
|---|---|
| `\n` | Line break |
| `\n\n` | New paragraph |
| `**bold**`, `*italic*`, `~~strike~~`, `==highlight==`, `` `code` `` | Inline styles |
| `- item` or `1. item` on their own lines (indent 2 spaces to nest) | Lists |
| `> text` | Quote |
| `### Heading`, `---` | Small heading, divider |
| `\| A \| B \|` then `\|---\|---\|` | Table |
| `[text](https://…)` | Link (opens in a new tab) |
| `<b>`, `<i>`, `<u>`, `<sub>`, `<sup>`, `<br>`, `<mark>`, `<ul><li>`, `<table>` … | The same as HTML |

Example:
```json
"rationale": "**Phenidone** builds the gray tones.\n\nKey points:\n- Phenidone: fast, grays\n- Hydroquinone: slow, blacks"
```
- Scripts, styles and event attributes (`onclick`…) are removed, and links must be `http(s)` or `mailto`. Images work: see [Images](#images).
- To show a literal `*`, `_` or `#`, write `\\*` in JSON.
- A `<` that isn't one of the tags above shows as text, so `a < b` is fine.
- Stems and choices aren't formatted: they keep their line breaks and LaTeX only.

## Images
Questions, choices and rationales can show images. Tap a question or rationale image to see it full screen.

### Where to put them
| In the JSON | Shows |
|---|---|
| `"imageUrl": "images/xray-12.png"` (with `"imageAlt"`) on the question | Under the stem |
| `"images": ["a.png", { "src": "b.png", "alt": "…" }]` | Several, under the stem |
| `"imageUrl": "…"` on a choice (its `"text"` can be empty) | Inside the choice |
| `<img src="a.png">` or `![alt](a.png)` inside a stem or choice text | Moved under the stem or into the choice |
| `![alt](a.png)` or `<img src="a.png">` in a rationale | Inside the rationale, where it's written |

`image` works the same as `imageUrl`.

### What an image address can be
- **A file name or relative path**, like `xray-12.png` or `images/xray-12.png`.
  - Load the image files in the Library along with the JSON: select them together, drop the whole folder, or use **Choose a folder**.
  - They're saved on the device, so they work offline from then on.
  - The app matches the full path first, then the end of the path, then just the file name. Keep file names unique across your banks.
- **A web address** (`https://…`).
  - On import, the app saves a copy for offline use if the host allows it.
  - If the host doesn't allow it, the image only shows with a connection, and the Library says so. Download those images and load them as files to use them offline.
- **A `data:image/…` URI.** It's embedded in the JSON, so it works anywhere with no extra files. Best for small images, since it makes the JSON bigger.

### When something's missing
- **On the question:** a placeholder names the file ("Image not loaded: images/xray-12.png").
- **In the Library:** the **Images** card lists every missing file. Add them at any time and the questions pick them up; there's no need to re-import the JSON.
- **Remove saved images** (in that card) frees the space. **Remove all questions** removes the images too.

Each address keeps its own data, images included (see [Your data doesn't move between addresses](#your-data-doesnt-move-between-addresses)).

## Math (LaTeX)
Stems, choices and rationales can contain LaTeX. It's rendered with the bundled KaTeX, so no connection is needed.

| Write | Shows as |
|---|---|
| `$x^2$` or `\(x^2\)` | Inline math |
| `$$...$$`, `\[...\]` or `\begin{align}...\end{align}` | Equation on its own line |
| `\$` | A literal dollar sign |

A `$` only starts math when it's directly followed by a character and closed by a `$` directly after one, so prices like "$5 and $10" stay as text. Invalid LaTeX is shown in red instead of breaking the question. In JSON files a backslash is written twice, e.g. `"\\frac{1}{2}"`. Exports from Reviewlution already do this.

## Your data doesn't move between addresses
Browsers keep data separately for each address. A bank you loaded at `file://…` isn't visible at `http://localhost:8080` or on your hosted site, and the reverse is also true. To move:
1. Re-import your question files at the new address.
2. Go to **Settings → Your progress**: **Export** at the old address, then **Import** at the new one.

## Updating an installed copy
The service worker (`sw.js`) keeps a cached copy of the app. After you change any app file:
1. Bump `VERSION` in `sw.js` (for example `'v1'` → `'v2'`). If you add a file, also add it to `ASSETS`.
2. Serve or upload the folder again.

Open copies then download the new version in the background and show **"A new version is ready" → Reload**.

## Files
| Path | What it is |
|---|---|
| `index.html` | Page shell. It adds the manifest only when served over http(s) |
| `app.js` | The whole app (classic script, no build step) |
| `styles.css` | Design tokens and components (see `docs/DESIGN.md`) |
| `sw.js` | Service worker: caches the app's own files and serves them from the cache first |
| `manifest.webmanifest` | App name, icons, colors, `.json` file handling |
| `icons/` | App icons: SVG, PNG 192/512, maskable, Apple touch, favicon |
| `fonts/` | Plus Jakarta Sans, Space Grotesk, Geist Mono (Latin subsets, OFL) |
| `vendor/katex/` | KaTeX 0.19.1 (MIT) for math: script, stylesheet and fonts, so LaTeX works offline |
| `schema.json` | JSON Schema for question files (editor autocomplete and checking) |
| `sample/` | `sample-questions.json` (an export, one item uses LaTeX), `handwritten-example.json` (every hand-written feature) and `images/` (the image it uses) |
