# Offline Reviewer

An installable web app for practicing multiple-choice exam questions offline. Load question banks as JSON, study them in several modes, and track mastery by subject and topic. It runs entirely in the browser, with no account, server or build step.

## Features

- **Six study modes:** Daily 10, Practice, Mistakes, Timed set, Flashcards and Sudden death.
- **Spaced repetition:** missed questions return after 1, 3, 7 and 14 days until cleared.
- **Progress tracking:** accuracy, streaks, weakest questions, and a mastery level for every question.
- **Rich content:** Markdown rationales, LaTeX math, images, select-all-that-apply items and source citations.
- **Linked banks:** load questions from a URL, share them, and pull in updates without losing progress.
- **Themes:** Classic plus 12 color themes, light and dark, including a high-contrast one.
- **Private by design:** questions and progress stay on your device.

## Contents

- [Getting started](#getting-started)
- [Question files](#question-files)
- [Formatting](#formatting)
- [Progress and mastery](#progress-and-mastery)
- [Themes](#themes)
- [Your data](#your-data)
- [Deployment](#deployment)
- [Troubleshooting](#troubleshooting)
- [Project structure](#project-structure)

## Getting started

**Without installing:** open `index.html` in a browser.

**As an installed app:** the app must be served over HTTPS or from `localhost`. To run it locally:

```sh
python -m http.server 8080
```

Open <http://localhost:8080>, then follow **Settings → App** for the install steps for your browser.

**First questions:** load [`sample/handwritten-example.json`](sample/handwritten-example.json) from the **Library** tab.

## Question files

The smallest valid file:

```json
[
  { "stem": "What is 2 + 2?", "choices": ["3", "4"], "answer": "B" }
]
```

| Resource | Use it for |
|---|---|
| [Question Authoring Guide](QUESTION-GUIDE.md) | Writing, converting or AI-generating questions, with a full [field reference](QUESTION-GUIDE.md#3-field-reference) |
| [`schema.json`](schema.json) | Autocomplete and validation: add `"$schema"` with the path to this file, as in the example below |
| [`handwritten-example.json`](sample/handwritten-example.json) | A working example of the format |

```json
{ "$schema": "../schema.json", "questions": [] }
```

Only multiple-choice and select-all-that-apply questions are supported. After each import, **Library → Last import** lists what was added, updated or skipped, and why.

### Loading from a link

In the Library, paste a link or raw JSON into **From a link or pasted text**. The host must allow cross-origin requests: GitHub, Gist and rentry.co work; Pastebin does not.

- **Updates:** use **Check for updates** in **Library → Files**. Progress is matched by question `id`, so keep ids stable. Questions removed from the file are kept until you remove them.
- **Sharing:** use **Share** in **Library → Files**, or write the link yourself as `https://your-site/?import=<URL-encoded file address>`. Recipients confirm before anything is imported.
- **Sets:** to publish several files behind one link, see [Set files](QUESTION-GUIDE.md#11-set-files-several-question-files-behind-one-link).

> **iPhone and iPad:** share links open in Safari, whose storage is separate from the installed app. To add the questions to the installed app, paste the file's link there instead.

## Formatting

### Formatting rationales

Rationales, takeaways and pearls support Markdown and basic HTML. Stems and choices support only line breaks and LaTeX.

| Write | Result |
|---|---|
| `\n`, `\n\n` | Line break, new paragraph |
| `**bold**`, `*italic*`, `~~strike~~`, `==highlight==`, `` `code` `` | Inline styles |
| `- item`, `1. item` | Lists (indent 2 spaces to nest) |
| `> text` | Quote |
| `### Heading`, `---` | Heading, divider |
| `\| A \| B \|` then `\|---\|---\|` | Table |
| `[text](https://…)` | Link |
| `<b>`, `<i>`, `<u>`, `<sub>`, `<sup>`, `<mark>`, `<br>` | Same as HTML |

To show a literal `*`, `_` or `#`, write `\\*` in JSON. Scripts, styles and event attributes are removed.

### Math

| Write | Result |
|---|---|
| `$x^2$` or `\(x^2\)` | Inline math |
| `$$…$$`, `\[…\]` or `\begin{align}…\end{align}` | Block equation |
| `\$` | Literal dollar sign |

In JSON, double every backslash: `"\\frac{1}{2}"`. Prices such as "$5 and $10" are left as text.

### Images

| Location | Syntax |
|---|---|
| Question | `"imageUrl": "images/xray.png"` with `"imageAlt"`, or an `"images"` array |
| Choice | `"imageUrl"` on the choice; `"text"` may be empty |
| Rationale | `![alt](images/xray.png)` |

An image address can be:

- **A relative path.** Load the image files together with the JSON. Keep file names unique across banks, since matching falls back to the name alone.
- **A web address.** The app saves an offline copy if the host allows it.
- **A `data:image/…` URI.** Best for small images.

Missing images are listed in the Library's **Images** card and can be added at any time.

## Progress and mastery

Each question's mastery level is based on its last 8 answers, with recent answers weighted more heavily.

| Level | Recent score | Also requires |
|---|---|---|
| New | Not answered | |
| Struggling | Below 50% | |
| Learning | 50% or more | |
| Proficient | 70% or more | At least 2 answers, latest one right |
| Mastered | 85% or more | At least 3 answers, latest one right |

To study only what you haven't mastered, choose **Setup → Questions → Not mastered**.

## Themes

Choose a theme in **Settings → Colour theme**. Classic, the default, can be dark, light or match your system. Every other theme is either light or dark.

| Theme | Type | Look |
|---|---|---|
| Classic | Light or dark | Neutral with orange buttons |
| Blueberry Cream | Light | Periwinkle and raspberry |
| Mango & Teal | Light | Mango yellow and deep teal |
| Dragonfruit | Light | Hot magenta and leaf green |
| Lavender Haze | Light | Soft lavender and purple |
| Washi Paper | Light | Warm paper and red ink, for long reading |
| Glacier | Light | Pale ice and clear blue |
| Tomato Basil | Light | Deep basil green and tomato red |
| Midnight Bloom | Dark | Violet night and orchid pink |
| Espresso Crema | Dark | Coffee brown and caramel |
| Deep Sea | Dark | Teal-black and aqua |
| Eclipse (OLED) | Dark | True black and sky blue, to save battery on OLED screens |
| Clarity | Light | High contrast, with blue for right and rust for wrong instead of green and red |

### Adding or editing a theme

A theme is defined in three places, which must use the same id:

1. **`styles.css`:** its colors, under `:root[data-palette="id"]`. A second rule sets the colors used inside cards.
2. **`app.js`:** its entry in `PALETTES`, which supplies the name, the Settings swatch and whether it is dark.
3. **`index.html`:** its entry in the `pal` list (`0` light, `1` dark), which applies the theme before the app loads.

## Your data

Questions and progress are stored by the browser, separately for each site address and device. Opening the app from a file, from `localhost` and from a hosted site gives three separate copies. To move between them:

1. Load your question files at the new address.
2. In **Settings → Your progress**, **Export** from the old address and **Import** at the new one.

## Deployment

Host this folder on any static HTTPS host. To release an update:

1. Increase `VERSION` in [`sw.js`](sw.js). List any new app files under `ASSETS`.
2. Publish to the **same address**. A new address starts with empty storage.

Open copies download the update and prompt the user to reload.

On Netlify, upload to the existing site's **Deploys** tab; Netlify Drop creates a new site.

## Troubleshooting

| Problem | Solution |
|---|---|
| Stuck on "Opening your question bank…" | Close every Reviewer tab and window, then reopen. If it continues, choose **Open without saved questions**. |
| "Your saved questions couldn't be opened" | Nothing has been deleted. Close every Reviewer tab and window, then reopen. Anything loaded in the meantime must be loaded again. |
| "…not valid JSON" | Check for a missing comma or quote, or a single backslash. |
| "…could not be read" or "The import stopped early…" | Choose the affected files again. Anything already imported is kept. |
| An update doesn't appear | Confirm `VERSION` was increased and the upload finished, then close and reopen the app. |
| Stuck on "Saving an offline copy…" | A file listed under `ASSETS` is missing from the host. Upload the whole folder again. |

On a phone, close the app by swiping it away from the recent-apps list.

## Project structure

| Path | Purpose |
|---|---|
| `index.html`, `app.js`, `styles.css` | Application (plain JavaScript, no dependencies to install) |
| `sw.js`, `manifest.webmanifest` | Offline support and installation |
| `schema.json` | JSON Schema for question files |
| `sample/` | Example question files |
| `fonts/`, `icons/` | Static assets |
| `vendor/katex/` | [KaTeX](https://katex.org) 0.19.1, for math |

## Third-party licenses

KaTeX is licensed under [MIT](vendor/katex/LICENSE). The Plus Jakarta Sans, Space Grotesk and Geist Mono fonts are licensed under the SIL Open Font License.
