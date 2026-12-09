# Offline Reviewer

A personal, offline question reviewer. The plan and design notes are in [../docs/07-offline-reviewer-plan.md](../docs/07-offline-reviewer-plan.md).

## Running it
- **On a computer:** double-click `index.html`. Everything works offline, but a page opened from a file can't be installed. To install it on desktop, run `python -m http.server 8080` in this folder and open <http://localhost:8080>.
- **On a phone:** open the hosted https copy. The **Install Reviewer on this device** card in the Library (also in **Settings → App**) shows the steps for your browser.

Once installed in Chrome or Edge, the app can open `.json` files from Explorer: right-click a file, then **Open with → Reviewer**. Question files are never uploaded. They stay in the browser on each device.

## Updating the app
1. Bump `VERSION` in `sw.js` (for example `'v10'` → `'v11'`). If you add a file, also add it to `ASSETS`.
2. Publish the changed files. If you deploy to Netlify by hand, drag the folder onto your site's **Deploys** tab. Don't use the main Netlify Drop page: it creates a new site at a new address.

Open copies download the new version in the background and show **"A new version is ready" → Reload**.

## Question file format
The full reference is [`schema.json`](schema.json), and [`sample/handwritten-example.json`](sample/handwritten-example.json) shows every feature. Reviewlution exports work unchanged.

**Writing, converting or generating questions:** see [`QUESTION-GUIDE.md`](QUESTION-GUIDE.md). It covers quality levels from minimum to complete, how to write each part, field mappings for converting other formats, and prompt templates for AI.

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
- **The answer:** `correctChoiceIds`, `correctChoiceId`, `answer` or `"correct": true` on the choices; the first one present is used. Each value can be a choice id, a letter (`"B"`, `"A, C"`, `["A", "C"]`) or the exact choice text. More than one correct answer makes the question select-all-that-apply.
- **`id`:** optional. When it's missing, one is made from the stem and choices, so re-importing a file updates its questions instead of duplicating them. If you give ids, keep each unique across **all** your files: an id reused for a different question replaces the older one.
- **`rationale`** (or `explanation`): shown after answering. Each choice can have its own `rationale` too.
- **`takeaway`** (or `bottomLine`), **`pearl`** (or `rememberThis`) and **`strategy`** (`{ "kind": "RECALL", "label": "…" }` or plain text): optional. They appear in the explanation card as Bottom line, Remember this and a strategy chip.
- **`references`** (or `sources`): optional. A list of plain strings or `{ "author", "year", "title", "edition", "publisher", "chapter", "pages", "url", "note" }`. Shown last in the explanation card under Sources; a title with a `url` becomes a link.
- **Optional:** `subjectName` / `subject`, `topicName` / `topic`, `tags`, `difficulty` (any label), `isSata`, and `lastSeenAt` (on re-import, an older copy doesn't replace a newer one).
- **`lockOrder`:** `true` keeps the written choice order even with shuffling on, and `false` always allows shuffling. When it's missing, the order is kept if a choice says something like "All of the above" or "Both A and B".

### From a link or pasted text
The Library's **From a link or pasted text** box takes either:
- **A link** (`https://…`) to a question file or an image. GitHub `blob`, Gist, Pastebin and rentry share-page links are turned into raw-file links automatically. The host must let apps read its files: GitHub (`raw.githubusercontent.com`), Gists, rentry.co and your own site do; **Pastebin does not**, so copy the paste's text and paste that instead. In a linked file, relative image paths load from next to it: `images/x.png` in `https://host/set/q.json` loads `https://host/set/images/x.png` and is saved for offline use when the host allows.
- **The JSON itself**, pasted in. Relative image paths are matched to images loaded on the device, as with files.

Ctrl+Enter (⌘+Enter) loads it too.

### Sets: several files behind one link
A set file lists question files, so a big bank split into parts loads, shares and updates from one link:

```json
{
  "title": "Anatomy",
  "files": ["cardio.json", "neuro/part1.json", "https://example.com/extra.json"],
  "images": ["images/diagram-1.png"]
}
```

- **`files`**: question files, relative to the set file or full https:// links (GitHub page links are turned into raw-file links). At most 50. A set can't list another set.
- **`images`** (optional): images to save for offline use straight away, even before a question shows them. Images used by the questions are saved anyway; list extras here.
- **`title`** (optional): shown in **Library → Files** and in the share prompt.

Load the set file's link like any other. Each question's relative images load from next to *its own* file, so `images/a.png` in `neuro/part1.json` means `neuro/images/a.png`. The set shows as one entry in **Files**; **Share** and **Check for updates** cover every file in it, including files added to the list later. If any listed file can't be loaded, nothing is imported, so a file that is temporarily down never looks like removed questions.

A set file must be loaded from its link. If you choose it from your device, Last import says so. A set pasted as text works when every entry is a full https:// link, but without a link of its own it can't be shared or checked for updates.

### Share links
A file loaded from a link gets a **Share** button in **Library → Files**. It shares (on phones) or copies a link like `https://your-site/?import=<link to the file>`. Opening it opens the Reviewer, checks the file, and asks **Add N shared questions?** before importing anything. You can also write these links by hand: put the file's address, URL-encoded, after `?import=`. Pasted text has no address, so it can't be shared this way: put it on a Gist or GitHub first.

On iPhone and iPad, an app added to the Home Screen keeps its own storage, separate from Safari. Open a share link in Safari and the questions go into Safari's copy, not the installed app. Paste the file's link into the installed app's **From a link or pasted text** box instead.

### Updates for linked files
Files loaded from a link remember where they came from. In **Library → Files**, the ↻ button next to one (or **Check all for updates**) loads the link again:
- If the file hasn't changed, nothing happens ("Already up to date").
- If it has, it's imported: new questions are added and changed ones replaced, and your progress is kept (matched by `id`, so keep ids stable when you edit a hosted file). **Last import** counts what actually changed.
- Questions the file no longer has are **kept** and listed in **Last import**, with a button to remove them.
- If the new version has no usable questions, nothing is changed.

A few seconds after the app opens (online), linked files not checked in the last 12 hours are checked in the background. A file with changes shows **Update available** with an **Update** button; nothing changes until you tap it. This check doesn't interrupt a review session that's in progress.

Hosts can cache files for a few minutes (GitHub raw files for about 5), so an edit you just pushed may not show up straight away.

### The import report
**Library → Last import** lists what was added, updated and skipped (with reasons), ids reused for a different question, and lookalikes: questions identical to one already loaded under another id.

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
- **A file name or relative path**, like `images/xray-12.png`. Load the image files in the Library with the JSON (select them together, drop the folder, or use **Choose a folder**). They're saved on the device and work offline. Matching falls back to the file name alone, so keep file names unique across your banks.
- **A web address** (`https://…`). The app saves an offline copy on import if the host allows it. If not, the image needs a connection and the Library says so: download it and load it as a file instead.
- **A `data:image/…` URI.** Embedded in the JSON, so it needs no extra files. Best for small images.

### When something's missing
- **On the question:** a placeholder names the file ("Image not loaded: images/xray-12.png").
- **In the Library:** the **Images** card lists every missing file. Add them at any time and the questions pick them up; there's no need to re-import the JSON.
- **Remove saved images** (in that card) frees the space. **Remove all questions** removes the images too.

## Math (LaTeX)
Stems, choices and rationales can contain LaTeX. It's rendered with the bundled KaTeX, so no connection is needed.

| Write | Shows as |
|---|---|
| `$x^2$` or `\(x^2\)` | Inline math |
| `$$...$$`, `\[...\]` or `\begin{align}...\end{align}` | Equation on its own line |
| `\$` | A literal dollar sign |

A `$` only starts math when it's directly followed by a character and closed by a `$` directly after one, so prices like "$5 and $10" stay as text. Invalid LaTeX is shown in red instead of breaking the question. In JSON files a backslash is written twice, e.g. `"\\frac{1}{2}"`.

## Stats
The **Stats** tab shows how you're doing on this device.

### The numbers
| Card | What it counts |
|---|---|
| **Accuracy** | Right answers ÷ all answers. A miss still counts after you fix it on a retry, so wrong once then right once is 50%, not 100% |
| **First try** | Questions you got right on your first answer ÷ questions answered |
| **Mastered** | Questions at the Mastered level (see below) |
| **Seen** | Questions answered at least once |
| **Mistakes due** | Missed questions scheduled to come back today |
| **Study streak** | Days in a row with at least one answer |

Subject and topic bars use the same accuracy, with the dashed line at your pass mark (**Settings → Pass mark**).

### Mastery
Each question has a level, worked out from its last 8 answers. Newer answers count more: each answer is worth 0.75 of the one after it.

| Level | Rule |
|---|---|
| New | Not answered yet |
| Struggling | Under 50% recently |
| Learning | 50% or more recently, but not yet Proficient |
| Proficient | 70% or more recently, at least 2 answers, latest one right |
| Mastered | 85% or more recently, at least 3 answers, latest one right |

Levels go up and down as you practise:

| Answers (oldest → newest) | Level |
|---|---|
| right ×3 | Mastered |
| wrong, then right ×3 | Proficient |
| wrong, then right ×4 | Mastered |
| right ×4, then wrong | Learning |

Every mode that records answers counts toward mastery, including Flashcards (your self-grade) and Timed sets (scored when you finish).

### Also on the Stats tab
- **Mastery bar:** your whole bank split by level. Each subject has a thin one too.
- **Last 14 days:** right and missed answers per day, and this week's accuracy against the week before. Hover over a day for its numbers.
- **Needs attention:** your 5 weakest questions, and a button that starts Practice with the weakest 20.

### Elsewhere
- **Results** after a run show how many questions went up a level, became mastered or slipped.
- **Setup → Questions → Not mastered** limits a run to questions below Mastered, including unseen ones.

### Older progress
Progress saved before mastery existed still gets a level, rebuilt from its totals (misses first, then correct answers, ending on your latest answer). The 14-day activity chart and streak start from the update, because daily answers weren't recorded before. **Settings → Your progress → Export** includes the activity. When you import, each day keeps whichever device's count is higher.

## Your data doesn't move between addresses
Browsers keep data separately for each address. A bank you loaded at `file://…` isn't visible at `http://localhost:8080` or on your hosted site, and the reverse is also true. To move:
1. Re-import your question files at the new address.
2. Go to **Settings → Your progress**: **Export** at the old address, then **Import** at the new one.

## Troubleshooting
On a phone, "close the app" below means swiping it away in the recent-apps list. Pressing Back or Home leaves it running.

### Stuck on "Opening your question bank…"
After about 5 seconds the loading screen explains what's wrong and shows two buttons, **Reload** and **Open without saved questions**.

| The screen says | What to do |
|---|---|
| "Another Reviewer tab or window is still open with an older version…" | This happens right after an update: an old copy still has your saved questions open. Close the other Reviewer tabs and windows, or close the app on a phone. Loading then continues by itself |
| "This is taking longer than usual…" | Close every Reviewer tab and window (or the app), then open it again |

If it still won't open, tap **Open without saved questions** to use the app now. When your saved questions can be opened again, a **"Your saved questions can be opened now" → Reload** notice appears.

### "Your saved questions couldn't be opened" (in the Library)
Your questions and progress are not deleted. Close every Reviewer tab and window (or the app), then open it again. Until then, anything you load goes into a small backup store, so load it again once your saved questions are back.

### Problems in Last import
| The report says | What to do |
|---|---|
| "…could not be read. It was moved, renamed, deleted or changed after you chose it." | The file changed between choosing it and the import, for example a cloud folder still syncing or a file you saved again. Choose it again. The other files in the batch still import |
| "…not valid JSON" | The file has a syntax error, often a missing comma or quote, or a single backslash. Open it in VS Code with the schema to find it (see [Checking a file while you write it](#checking-a-file-while-you-write-it)) |
| "The import stopped early…" | Whatever was read before the problem is kept. Choose the remaining files again |

Once a file has been imported, its questions and images are copied into the app. Moving, renaming or deleting the original files afterwards is safe.

### Other problems
| What you see | What to do |
|---|---|
| An update doesn't show up | Check that `VERSION` in `sw.js` was bumped and the upload finished. Then close the app completely and open it again |
| Settings → App is stuck on "Saving an offline copy…" | A file listed in `ASSETS` in `sw.js` is missing from the upload. Upload the whole `reviewer` folder again |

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
| `sample/` | Example files: an export, and `handwritten-example.json` showing every feature |
