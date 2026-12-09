# Question Authoring Guide

How to write, convert and generate multiple-choice questions for the Reviewer. It's written for **nursing** banks first, and all its examples are nursing. It works the same for other clinical fields (radiography, medical technology and so on): skip the parts headed **Nursing** and swap the roles as 4.11 describes. Use it to:

- write a question quickly by hand,
- bring a question up to the full standard,
- convert an existing JSON file, spreadsheet or database into this format,
- generate a new set of questions with an AI.

The rules here match what the app's importer accepts (`normalize()` in `app.js`) and what `schema.json` describes. If they ever disagree, the importer wins.

**For AI assistants:** read sections 1 to 4 before writing anything. Never invent a reference (4.10); flag what you can't source. Section 7 covers converting existing data, section 8 covers generating new sets, and section 9 is the checklist to run before you hand back a file.

---

## Contents
1. [The file](#1-the-file)
2. [Quality levels: from minimum to complete](#2-quality-levels-from-minimum-to-complete)
3. [Field reference](#3-field-reference)
4. [Writing each part](#4-writing-each-part)
5. [Formatting, math and images](#5-formatting-math-and-images)
6. [Ids, re-imports and duplicates](#6-ids-re-imports-and-duplicates)
7. [Converting existing data](#7-converting-existing-data)
8. [Generating a new set](#8-generating-a-new-set)
9. [Checklist before import](#9-checklist-before-import)
10. [Prompt templates](#10-prompt-templates)

---

## 1. The file

A question file is JSON, saved as UTF-8 with a `.json` extension. These shapes are all accepted:

| Shape | Example |
|---|---|
| Plain array (simplest) | `[ {question}, {question} ]` |
| Object with a list (**recommended**, because editors can check it against the schema) | `{ "$schema": "../schema.json", "questions": [ … ] }` |
| The list under `items` or `data` instead of `questions` | `{ "data": [ … ] }` |
| JSON Lines: one question object per line | `{…}\n{…}` |
| Objects separated by commas with no surrounding `[ ]` (for example, copied out of an array) | `{…}, {…}` |
| A single question object | `{ "stem": …, "choices": … }` |

Put the questions for one subject or topic in one file. Name files in lowercase with hyphens, for example `management-of-care-delegation-01.json`.

### 1.1 Set files: several question files behind one link
A bank split into several files can be published as a **set**: a small JSON file that lists the question files. Learners load, share and update the whole bank from the set's one link (Library → **From a link or pasted text**). A set file holds no questions itself.

```json
{
  "title": "NCLEX Management of Care",
  "files": [
    "management-of-care-delegation-01.json",
    "management-of-care-delegation-02.json",
    "prioritization/management-of-care-priority-01.json"
  ],
  "images": ["images/delegation-chart.png"]
}
```

| Field | Required | What it does |
|---|---|---|
| `files` | Yes | The question files, in any shape from the table above. Each entry is a path relative to the set file, or a full `https://` link (GitHub page links are turned into raw-file links). An entry may also be `{ "url": "…" }`. At most 50. |
| `images` | No | Images to save for offline use as soon as the set loads, even before a question shows them. Images the questions use are saved anyway, so list only extras. |
| `title` | No | Shown in Library → Files and in the prompt a share link opens. |

Rules:
- **A set can't list another set.** The importer recognises a set as an object that has `files` but no `questions`, `items` or `data` list, so a question file with a top-level `files` array and no `questions` list would be read as a set. Keep the questions under `questions`.
- **Image paths are relative to the question file that uses them**, not to the set file. `images/a.png` written in `prioritization/management-of-care-priority-01.json` loads `prioritization/images/a.png`.
- **All or nothing:** if any listed file can't be loaded, nothing is imported. Check every path before publishing.
- **Host it where apps can read it:** GitHub (a repository or a Gist), rentry.co, or your own site. Pastebin blocks apps from reading it. A set must be loaded from its link; one chosen from the device is rejected with a message.
- Name the set file plainly, for example `set.json`, and keep it in the folder with the question files.
- `schema.json` describes question files only, not set files.

A published set stays updatable: learners tap **Check for updates** and get changed and added questions with their progress kept. That only works when ids stay stable (section 6).

---

## 2. Quality levels: from minimum to complete

Every level imports and works. Higher levels give the learner more after they answer.

| Level | Use it for | Adds |
|---|---|---|
| **L0 Minimum** | A quick capture, testing | Stem, choices, answer |
| **L1 Quick** | Handwritten notes and quick sets | General rationale, subject and topic |
| **L2 Standard** | Normal question banks | A reason on every choice, difficulty, id |
| **L3 Complete** (**the target**) | Banks you'll study seriously and share | Takeaway, pearl, strategy and **references** |

References can be added at any level, but a question is only **complete** when its answer and rationale can be traced to a source (4.10).

### What the learner sees

| Field | Practice (after answering) | Review / Study | Flashcards (back) |
|---|---|---|---|
| choice `rationale` | Inside each choice. Your pick and the correct answer show at once; the others sit behind "Show N more reasons" | Under each choice | Under the correct answer |
| `takeaway` | Card: **Bottom line** (shown first) | Same card | Same card |
| `rationale` | Card: **Why** | Same card | Same card |
| `pearl` | Card: **Remember this** (gold box) | Same card | Same card |
| `strategy` | A chip next to the first card heading | Same | Same |
| `references` | Card: **Sources** (last, small print; titles with a `url` are links) | Same card | Same card |

Card sections with no data are left out.

L0 to L2 build up the same question, so you can see what each level adds. L3 shows a full scenario question.

### L0: Minimum
```json
{ "stem": "Which medication reverses the anticoagulant effect of heparin?", "choices": ["phytonadione (vitamin K)", "protamine sulfate"], "answer": "B" }
```

### L1: Quick
```json
{
  "stem": "Which medication reverses the anticoagulant effect of heparin?",
  "subject": "Pharmacological and Parenteral Therapies",
  "topic": "Anticoagulants",
  "choices": ["protamine sulfate", "phytonadione (vitamin K)", "naloxone", "acetylcysteine"],
  "answer": "A",
  "rationale": "**Protamine sulfate** neutralizes heparin; phytonadione (vitamin K) is the reversal agent for warfarin."
}
```

### L2: Standard
```json
{
  "id": "PPT-ANTICOAG-0001",
  "stem": "Which medication reverses the anticoagulant effect of heparin?",
  "subject": "Pharmacological and Parenteral Therapies",
  "topic": "Anticoagulants",
  "difficulty": "EASY",
  "choices": [
    { "text": "protamine sulfate", "correct": true, "rationale": "It binds heparin into an inactive complex, so the anticoagulant effect stops within minutes." },
    { "text": "phytonadione (vitamin K)", "rationale": "The reversal agent for **warfarin**: it restores the vitamin K–dependent clotting factors, and takes hours to work." },
    { "text": "naloxone", "rationale": "An opioid antagonist, used for opioid-induced respiratory depression." },
    { "text": "acetylcysteine", "rationale": "The antidote for **acetaminophen** overdose." }
  ],
  "rationale": "Each anticoagulant has its own reversal agent. Heparin acts at once through antithrombin, so it needs a direct neutralizer. Warfarin blocks the making of vitamin K–dependent clotting factors, so vitamin K reverses it, but slowly."
}
```

### L3: Complete (the target)
```json
{
  "id": "MOC-DELEG-0001",
  "stem": "The RN is planning care for four clients on a medical-surgical unit. Which task is appropriate to delegate to the unlicensed assistive personnel (UAP)?",
  "subject": "Management of Care",
  "topic": "Delegation",
  "difficulty": "MEDIUM",
  "tags": ["delegation", "uap"],
  "takeaway": "Delegate **routine, predictable tasks** for stable clients; keep anything that needs assessment, teaching or evaluation.",
  "strategy": { "kind": "DELEGATION", "label": "Delegate stable, routine, predictable tasks" },
  "choices": [
    { "text": "Measure vital signs for a client with stable pneumonia", "correct": true,
      "rationale": "A standard, unchanging procedure on a **stable** client with a predictable result: within UAP training." },
    { "text": "Teach a client with new diabetes to self-inject insulin",
      "rationale": "Teaching needs nursing knowledge and judgment, so it stays with the RN." },
    { "text": "Check a client who reports new chest pain since breakfast",
      "rationale": "A new symptom needs **assessment**, and the client may be unstable. The RN goes." },
    { "text": "Find out whether an as-needed opioid relieved a client's pain",
      "rationale": "Judging a client's response to a medication is **evaluation**, which can't be delegated." }
  ],
  "rationale": "The RN can delegate **tasks**, but not the nursing process. Assessment, planning, teaching and evaluation need clinical judgment, so they stay with the RN. A task can be delegated when the client is stable, the outcome is predictable, and the procedure is the same every time.",
  "pearl": "The RN keeps the EAT: Evaluate, Assess, Teach.",
  "references": [
    { "author": "National Council of State Boards of Nursing; American Nurses Association", "year": 2019,
      "title": "National Guidelines for Nursing Delegation", "note": "Five rights of delegation; responsibilities of the delegating RN" }
  ]
}
```

---

## 3. Field reference

**Canonical names are in bold.** Prefer them when you write new files. The importer also accepts the alternate names, so they're useful when converting. When several names are present, the first one in the list wins.

### Question

| Field (alternate names) | Type | Required | Notes |
|---|---|---|---|
| **`stem`** (`question`) | string | **yes** | The question text. Plain text plus LaTeX, **no Markdown**. If there's no stem but there is an image, it becomes "Refer to the image." |
| **`choices`** | array | **yes, 2 or more** | Strings, or choice objects (see below). Aim for 4. |
| *answer*: **`correctChoiceIds`** → `correctChoiceId` → **`answer`** (`answers`, `correct`, `correctAnswer`) → `"correct": true` on choices | see 3.3 | **yes** | The first one present wins. More than one correct answer makes it select-all-that-apply (SATA). |
| **`id`** | string | no (recommended from L2) | Unique across **all** files. See section 6. |
| **`rationale`** (`explanation`) | string, formatted | no (L1) | The general "Why". |
| **`takeaway`** (`bottomLine`, `bottom_line`) | string, formatted | no (L3) | One-sentence Bottom line. |
| **`pearl`** (`rememberThis`, `mnemonic`) | string, formatted | no (L3) | A line to memorize. |
| **`strategy`** | `{ "kind", "label" }` or string | no (L3) | A chip. `kind` comes from the list in 4.8. |
| **`references`** (`sources`, `refs`) | array of strings or reference objects (3.4) | no (L3) | The sources behind the answer and rationale, shown under **Sources**. A single string or object also works. |
| **`subject`** (`subjectName`) | string | no | Defaults to "Uncategorized". |
| **`topic`** (`topicName`) | string | no | Defaults to the first tag, then "General". |
| **`difficulty`** | string | no | `EASY`, `MEDIUM`, `HARD`. Any label works and is converted to capitals; `AVERAGE` becomes MEDIUM, `DIFFICULT` becomes HARD, and a missing value becomes `UNRATED`. |
| **`tags`** | string[] | no | Free labels. Used for search and as the topic fallback. A single string is read as one tag. |
| **`isSata`** | boolean | no | Forces SATA even with one correct answer. Rarely needed. |
| **`lockOrder`** (`shuffleChoices: false`) | boolean | no | `true` keeps the written choice order. If it's missing, the order is locked automatically when a choice says "All of the above", "None of the following", "Both A and B" or similar. Set `false` to turn off that detection when a choice only *sounds* like one of those (for example "Any of the following symptoms"). |
| **`imageUrl`** / `image` + **`imageAlt`**, **`images`** | string / object / array | no | Images under the stem. |
| `lastSeenAt` | ISO date | no | On re-import, an older copy doesn't replace a newer one. |
| `itemType` | string | — | Anything other than `MCQ` is **skipped**. |
| `ngnLayout` | any | — | Any non-null value is **skipped** (NGN isn't supported). |

### Choice (an object, or a plain string)

| Field (alternate names) | Type | Notes |
|---|---|---|
| **`text`** | string | Plain text plus LaTeX, **no Markdown**. Can be empty if there's an image. |
| **`id`** (`label`) | string | Optional. Defaults to its letter by position (A, B, C…). |
| **`correct`** (`isCorrect`) | `true` | Marks a correct choice. Used only if no question-level answer field is present. |
| **`rationale`** (`explanation`, `why`) | string, formatted | Why this choice is right or wrong. |
| **`imageUrl`** / `image` + `imageAlt` | | An image in the choice. |

### 3.3 Answer values
Each value can be:
- a **letter by position as written in the file**: `"B"`, `"b"`, `"B."`, `"B)"`;
- **several letters**: `"A, C"`, `"A C"`, `"A;C"` or `["A", "C"]`;
- a **choice id**: `"m2"`;
- the **exact choice text** (case doesn't matter): `"protamine sulfate"`.

A choice **id** is matched before a letter. If your choices have ids that are themselves letters but not in A, B, C order (say the first choice has `"id": "C"`), then `"answer": "C"` points to that choice, not to the third one. Either drop such ids or answer with ids throughout.

**Pick one way per file. The safest is `"correct": true` on the choice objects,** because it can't drift when choices are reordered.

> ⚠ **The `correct` field name collision.** At question level, `correct` is read as the **answer key**. Never put rationale text (or anything else) in a question-level field called `correct`. Rename it to `rationale` first. See 7.4.

### 3.4 Reference object
A reference is a plain string (a full citation written out) or an object. Every field is optional, but give enough for someone to find the passage again.

| Field (alternate names) | Example | Shown as |
|---|---|---|
| **`author`** (`authors`, a string or an array) | `"Potter, P. A.; Perry, A. G."` or an organization | `Author` |
| **`year`** | `2023` | `(2023).` |
| **`title`** | `"Fundamentals of Nursing"` | *Title*, or a link when `url` is set |
| **`edition`** | `11` or `"Revised"` | `(11th ed.)` |
| **`publisher`** | `"Elsevier"` | `Elsevier.` |
| **`chapter`** (`section`) | `"Infection Prevention and Control"` | `Infection Prevention and Control,` |
| **`pages`** (`page`) | `"412–415"` | `p. 412–415.` |
| **`url`** | `"https://www.cdc.gov/…"` | The link target (http and https only) |
| **`note`** | `"Order of removing PPE"` | Printed last: say *what* this source supports |

```json
"references": [
  { "author": "Potter, P. A.; Perry, A. G.; Stockert, P. A.; Hall, A. M.", "year": 2023, "title": "Fundamentals of Nursing",
    "edition": 11, "publisher": "Elsevier", "chapter": "Infection Prevention and Control", "note": "Order of removing PPE" },
  "Centers for Disease Control and Prevention. Sequence for Putting On Personal Protective Equipment (PPE)."
]
```

Add `pages` only after checking them in the edition you cite.

The objects are better than strings: each part can be checked and kept consistent, and a whole bank can later be searched for one edition.

---

## 4. Writing each part

Each part has its own job. **Don't repeat the same sentence in two places.** The learner sees all of them together.

| Part | Its job | Length |
|---|---|---|
| Stem | Ask one clear question | 1–3 sentences |
| Choices | One correct answer and believable wrong ones | Short, parallel |
| Choice rationale | Why *this* choice is right or wrong | 1–2 sentences |
| Rationale ("Why") | The underlying principle, connecting the choices | 2–5 sentences |
| Takeaway ("Bottom line") | The rule to apply next time | 1 sentence, ≤ 25 words |
| Pearl ("Remember this") | A short, memorable line | ≤ 20 words |
| Strategy | How to approach this *type* of question | `kind` + a label ≤ 8 words |
| References | Where the answer and rationale can be checked | 1–3 sources |

### 4.1 Stem
- Ask **one** thing. Put the question at the end and end it with `?`. Fill-in-the-blank (`…is called:`) is acceptable.
- Include everything needed to answer it and nothing more. Clinical or scenario details are fine if they matter.
- Prefer positive wording. For a negative question, write it in capitals: "Which is **NOT**…" becomes `Which is NOT…` (stems aren't formatted).
- Don't give clues, such as a word in the stem repeated only in the correct choice, or grammar (a/an, singular/plural) that fits one choice.
- SATA: end with "Select all that apply."

### 4.2 Choices
- **Four** choices is the target (minimum 2; 3–5 is fine).
- **Exactly one correct answer**, except for SATA.
- **Parallel and similar in length.** The correct answer shouldn't be the longest or most detailed.
- **Believable wrong answers**: common misconceptions, related but wrong concepts, the right idea in the wrong context, and common calculation errors.
- Avoid absolutes that give the answer away ("always", "never"), "All/None of the above" unless it's truly needed, and joke options.
- Don't start choices with "A.", "B)" and so on. The app adds the letters.
- Numbers: put them in ascending order and set `"lockOrder": true`.

### 4.3 Choice rationale (each option's reason)
- **Correct choice:** say *why it works*. Name the mechanism or rule.
- **Wrong choice:** say *why it's wrong*, and if possible *what it would be right for* ("That's the reversal agent for warfarin").
- Don't start with "Correct." or "Incorrect." The app shows the verdict.
- Don't just reword the choice ("Phytonadione is not the antidote for heparin").

### 4.4 Rationale ("Why")
- Explain the **principle** that decides the question, in 2–5 sentences.
- Compare the options where it helps ("Heparin… whereas warfarin…"), but don't go through every choice again; that's what the choice reasons are for.
- Bold 1–3 key terms. A small table or list is fine when it really makes things clearer.
- When choice reasons are present, the rationale must not repeat the correct choice's reason.

### 4.5 Takeaway ("Bottom line")
- **One sentence**, worded as a **rule or action you can reuse**, not a summary of this question.
- Good: "Delegate routine, predictable tasks for stable clients; keep anything that needs assessment, teaching or evaluation."
- Bad: "The answer is measuring vital signs." (That's specific to this question.)
- Bold at most one phrase.

### 4.6 Pearl ("Remember this")
- A short line to **memorize**: a mnemonic, a contrast, a number pair or a vivid phrase.
- **Must be worded differently from the takeaway.** If it just repeats it, leave the pearl out.
- Examples: "The RN keeps the EAT: Evaluate, Assess, Teach." · "Insulin: clear before cloudy (regular before NPH)." · "Heparin → protamine; warfarin → vitamin K."

### 4.7 When to leave a field out
An empty field is better than a weak one. Leave out the takeaway, pearl or strategy rather than padding them. For references this is a hard rule: **an empty `references` is better than an invented one** (4.10). The card simply doesn't show that section.

### 4.8 Strategy
`{ "kind": "<KIND>", "label": "<short how-to>" }`. The app shows it as "Kind · label": `RECALL` shows as "Recall", and `CJMM_STEP` shows as "CJMM step" (known acronyms keep their capitals).

The label is an **instruction**, ≤ 8 words, starting with a verb. `kind` is free text to the importer, but use only the kinds below so banks stay consistent. Write kinds in CAPITALS with underscores.

#### The kinds
The first eleven work for any subject. The last three are for **Nursing** banks. A nursing bank can use any kind in the list.

| kind | Use when the question asks you to… | Example label |
|---|---|---|
| `RECALL` | Remember a fact, definition or value: normal ranges, drug classes, antidotes | Pair each anticoagulant with its antidote |
| `UNDERSTANDING` | Explain why or how something works: pathophysiology, drug action | Trace the cause to its effect |
| `APPLICATION` | Use a rule in a new scenario | Apply the rule to this client |
| `CALCULATION` | Compute a value: doses, drip rates, intake and output | Convert units before setting up the dose |
| `PRIORITIZATION` | Choose which client, problem or need comes first | Apply ABCs, then acute over chronic |
| `COMPARISON` | Tell apart similar things | Contrast heparin and warfarin |
| `IDENTIFICATION` | Identify something in an image, rhythm strip or pattern | Check the P waves, then the QRS |
| `SEQUENCE` | Put steps in order | Anchor the first and last steps |
| `NEGATIVE` | Answer a NOT / EXCEPT / LEAST stem | Find the three that fit, choose the odd one |
| `SAFETY` | Prevent harm: falls, infection, medication errors, restraints | Remove the hazard before anything else |
| `COMMUNICATION` | Choose the best therapeutic or professional response | Reflect the feeling; don't reassure falsely |
| `CJMM_STEP` (Nursing) | Make one step of a clinical judgment, from the NCSBN Clinical Judgment Measurement Model (table below) | Recognize cues: spot the finding that's off |
| `SCOPE` (Nursing) | Know what a role may legally do, and professional duties: consent, reporting, documentation, ethics | Check what the license permits |
| `DELEGATION` (Nursing) | Assign a task to an LPN/LVN, a UAP or another RN | Delegate stable, routine, predictable tasks |

**`CJMM_STEP`: name the step at the start of the label**, so the chip reads, for example, "CJMM step · Analyze cues: link the findings to a cause". Use the step names exactly as written here:

| CJMM step | Typical stem | Example label |
|---|---|---|
| Recognize cues | Which findings require follow-up? | Recognize cues: spot the finding that's off |
| Analyze cues | The findings are consistent with which condition? | Analyze cues: link the findings to a cause |
| Prioritize hypotheses | Which complication is the client at highest risk for? | Prioritize hypotheses: rank by threat to life |
| Generate solutions | Which intervention should the nurse plan? | Generate solutions: match outcome to intervention |
| Take action | Which action should the nurse take? | Take action: act on the priority now |
| Evaluate outcomes | Which finding shows the treatment is working? · Which statement indicates a need for further teaching? | Evaluate outcomes: compare with the expected result |

CJMM steps can be tested with ordinary multiple-choice questions. NGN item layouts (matrix, drag-and-drop, bowtie and so on) still can't be imported; see section 3.

#### Choosing one kind
A question gets **one** kind: the one that names the decision the learner has to make. When two seem to fit, use the first match in this order:

1. Who may do the task? Use **`DELEGATION`** when assigning it to someone else, and **`SCOPE`** when the question is whether a role may do it at all, or about consent, reporting or documentation.
2. What should the nurse say? Use **`COMMUNICATION`**.
3. Which harm must be prevented? Use **`SAFETY`**.
4. Is the choice between **several clients**, or between competing needs ranked by a framework (ABCs, Maslow, acute over chronic)? Use **`PRIORITIZATION`**.
5. Does the question need a number worked out? Use **`CALCULATION`**.
6. Does the question work through **one client's data** to reach a judgment, including that client's next action or a "need for further teaching" stem? Use **`CJMM_STEP`** and name the step.
7. Otherwise, use the kind that describes the task: `RECALL` for a plain fact, or `COMPARISON`, `IDENTIFICATION`, `SEQUENCE` and so on.

### 4.9 Subject, topic, difficulty, tags
- **Subject** is the broad area and **topic** is the specific area within it. Spell them the same way in every file. The app groups by exact text, so "Management of Care" and "MANAGEMENT OF CARE" are two different groups. Pick one style (Title Case is recommended) and stick to it.
- **Difficulty:** `EASY` means direct recall; `MEDIUM` means applying one rule or telling two concepts apart; `HARD` means several steps, close wrong answers or combining ideas. **Nursing:** the NCLEX tests mostly at the application level and above, so keep EASY questions to a small share of a bank.
- **Tags:** 0–4 lowercase keywords.

#### Nursing subjects (NCLEX Client Needs)
For nursing banks, use the NCLEX test plan's Client Needs subcategories as the **subject**, spelled exactly as below, and the content area as the **topic**. This way every nursing bank groups and reports the same way, and the scores line up with the exam's own breakdown. Editors that read `schema.json` suggest these names as you type.

| Client Needs category | `subject` | Id prefix | Example `topic` values |
|---|---|---|---|
| Safe and Effective Care Environment | `Management of Care` (RN) · `Coordinated Care` (PN) | `MOC` · `CC` | Delegation, Prioritization, Legal and Ethical, Advance Directives, Informed Consent |
| | `Safety and Infection Control` | `SIC` | Isolation Precautions, Fall Prevention, Restraints, Handling Hazardous Materials |
| Health Promotion and Maintenance | `Health Promotion and Maintenance` | `HPM` | Growth and Development, Prenatal Care, Immunizations, Health Screening |
| Psychosocial Integrity | `Psychosocial Integrity` | `PSY` | Therapeutic Communication, Crisis Intervention, Substance Use, Grief and Loss |
| Physiological Integrity | `Basic Care and Comfort` | `BCC` | Nutrition, Mobility, Elimination, Non-pharmacological Comfort |
| | `Pharmacological and Parenteral Therapies` | `PPT` | Anticoagulants, Medication Administration, Dosage Calculation, IV Therapy, Blood Products |
| | `Reduction of Risk Potential` | `RRP` | Lab Values, Diagnostic Tests, Potential Complications, Vital Signs |
| | `Physiological Adaptation` | `PA` | Fluid and Electrolytes, Hemodynamics, Medical Emergencies, Pathophysiology |

- Use `Management of Care` for NCLEX-RN banks and `Coordinated Care` for NCLEX-PN banks. Don't mix the two in one bank.
- The first column is only there to show where each subject sits in the test plan. Don't use it as the subject: it's too broad, and Physiological Integrity alone would hold four subjects' worth of questions.
- Keep topics in Title Case, and keep a list of the topics you use so new files reuse them. A body system (Cardiovascular, Respiratory…) is a good topic inside `Physiological Adaptation` or `Reduction of Risk Potential`.
- The subject says *what area of care* a question covers, and the strategy kind says *what decision* it tests. For example, a question about assigning a stable client to a UAP has subject `Management of Care` and strategy `DELEGATION`.

### 4.10 References
References make a question checkable: anyone can open the source and confirm the answer, now or when the bank is reviewed later. Write the question **from** the source, not the other way round.

**Order of work**
1. Pick the source first, and find the passage that settles the question.
2. Write the correct answer and the rationale so they agree with that passage. Distractors can come from the same source (the antidote for a different drug, a finding of a different condition).
3. Cite it, with enough detail to find the passage again: edition and chapter at least, pages when you have them, and a `note` saying what it supports.

**Good sources**, in this order:
- Official standards and guidelines: NCSBN (test plans, delegation guidelines), CDC, WHO, AHA, The Joint Commission (National Patient Safety Goals), ISMP, and the regulator for your field.
- Current editions of standard textbooks and drug references for the field.
- Peer-reviewed reviews or clinical practice guidelines.

**Weak sources: don't cite them alone.** Other question banks and review-book rationales, Wikipedia, blogs, videos, class notes, and AI answers.

**Rules**
- **Never invent a reference** or a detail of one (a page, an edition, a URL). If you can't check it, leave it out. An AI generating questions must follow this too: cite only sources it is sure exist, never invent pages, and flag every question it couldn't source.
- 1–3 sources per question. One good source beats three loose ones.
- Prefer the **current edition**. When standards change (a new CPR guideline, a new test plan), update the rationale and the reference together.
- The rationale must not say more than the sources do. If a claim in the rationale isn't in any listed source, add a source or cut the claim.
- When sources disagree, follow the most recent official guideline, and say so in the rationale if the difference matters on the exam.
- Use one citation style per bank. Write the same book the same way every time (same author list, title and edition), so a search for it finds every question.

### 4.11 Nursing wording rules
These follow NCLEX conventions. For other clinical fields, keep the same rules and swap the roles (for example "the patient" and "the technologist").

**People and roles**
- Say **"the client"** in nursing banks (NCLEX wording) and "the patient" in other fields. Use one term per bank.
- The person acting is **"the nurse"**. Say whether the bank assumes an RN or a PN, and keep that across the bank; in stems where it matters, write "the RN" or "the PN".
- Say **"the health care provider"** (HCP), not "doctor" or "physician", unless the role really matters to the question.
- Give age, setting and the findings that matter. Mention gender, ethnicity or other identity only when it changes the clinical answer.

**Stems**
- Ask from the nurse's point of view: "Which action should the nurse take **first**?" or "Which statement by the client indicates a **need for further teaching**?"
- Use the standard priority words: *first*, *priority*, *most important*, *best*, *initial*, *immediate*. For negative stems, write NOT, EXCEPT or LEAST in capitals (4.1), and also consider rewording as "need for further teaching" or "requires follow-up".
- For lab values, give the value **with its units** and put a normal range in the stem when labs vary by facility. Take the ranges from the cited source.

**Choices**
- An action choice starts with a verb: "Assess…", "Elevate…", "Administer…".
- Assessment comes before action unless the client is in immediate danger. Write distractors that skip assessment when the safe answer is to assess.
- **"Notify the health care provider" must not be an easy way out.** Make it correct only when the nurse can't act independently, or has already done what nursing can do and still needs an order or the provider's assessment. Otherwise, treat it as a distractor and explain why.
- Avoid "always" and "never" unless they are truly the rule (for example "Never recap a used needle").

**Medications, doses and abbreviations**
- Use **generic drug names**, in lowercase. Add a brand name in brackets only when the exam you're preparing for uses it.
- Follow safe-writing rules (ISMP and The Joint Commission "Do Not Use" list): a leading zero (`0.5 mg`), no trailing zero (`5 mg`, not `5.0 mg`), `units` in full (not `U` or `IU`), `mcg` (not `µg`), `mL` (not `cc`), and no abbreviations such as `QD`, `QOD`, `MS` or `MSO4`.
- Spell out abbreviations the first time they appear in a question, except common ones such as BP, HR, IV, mg and mL.
- **Dosage calculation:** give every number needed, put numeric choices in ascending order with `lockOrder: true`, and show the working in the rationale with LaTeX (section 5).

**Practice standards**
- Follow the standards of the exam the bank targets (for NCLEX, United States practice). If a bank targets another country's licensure exam, say so in its tags or file name, and cite that country's references.

---

## 5. Formatting, math and images

**Formatted fields** support Markdown and simple HTML: `rationale`, choice `rationale`, `takeaway` and `pearl`. **Stems and choice text are not formatted**: they keep their line breaks and LaTeX only.

| Write (in JSON) | Shows as |
|---|---|
| `\n` / `\n\n` | Line break / new paragraph |
| `**bold**`, `*italic*`, `==highlight==`, `` `code` `` | Inline styles |
| `- item` on its own line | List |
| `\| A \| B \|\n\|---\|---\|\n\| 1 \| 2 \|` | Table |
| `<b>`, `<i>`, `<u>`, `<sub>`, `<sup>`, `<br>` | The same as HTML (scripts and styles are removed) |
| `$x^2$`, `$$…$$`, `\(…\)`, `\[…\]` | LaTeX, in any field |

- In JSON, a backslash is written twice: `"\\frac{1}{2}"`, and a literal dollar sign is `"\\$"`.
- **Images:** `"imageUrl": "images/file.png"` with `"imageAlt"` on a question or choice, or `![alt](images/file.png)` inside a formatted field. Load the image files together with the JSON. Keep image file names unique across all banks. **Always write alt text.**
- **Hosted files:** when a question file is loaded from a link, its relative image paths load from next to that file (`images/file.png` beside `https://host/bank/q.json` is `https://host/bank/images/file.png`). Publish the `images` folder alongside the JSON, with the same paths. For sets, see 1.1.

The full details are in [README.md](README.md#formatting-rationales).

---

## 6. Ids, re-imports and duplicates

- **No `id`:** the app makes one from the stem and choices. Re-importing the same file then updates its questions, but editing a stem or choice later creates a new question.
- **With an `id`** (recommended from L2): edits keep the learner's progress. **An id must be unique across every file you'll ever load.** Reusing an id for a different question replaces the older question.
- **Hosted files and sets** (loaded from a link): give every question an `id`. When learners check for updates, questions are matched by id. An unchanged id with edited content is an update, and the learner's progress is kept. A changed id counts as a new question, and the old one is listed as no longer in the file.
- Format: `<SUBJECT>-<TOPIC>-<NNNN>` in capitals, for example `MOC-DELEG-0001` or `PPT-ANTICOAG-0001`. Nursing banks use the subject prefixes in 4.9. Never reuse or renumber an id once it's published.
- Converting from a database: use the database's primary key as `id` (for example a ULID like `01M636NB7B98TX83TEP8E2JZHA`).
- The import report (**Library → Last import**) lists questions that were added, updated or skipped, ids reused for a different question, and lookalikes (the same content under a different id).

---

## 7. Converting existing data

### 7.1 Steps
1. **Look at the source.** List every field and what it means. Find the list of questions, the answer key and where choices are stored (as an array, as columns, or in a separate table).
2. **Map** each source field to a canonical field (7.2). Write the mapping down before converting.
3. **Convert with a script**, not by hand, for anything over about 10 questions (7.5). Keep the original wording; convert the structure, not the content.
4. **Fix only what breaks import:** missing answers, fewer than 2 choices, `correct` holding text, choice prefixes like "A. ".
5. **Optional upgrade:** add the missing L2/L3 fields in a separate step (8.4), so conversion and authoring stay apart.
6. **Run the checklist** (section 9), then import and read **Last import**.

### 7.2 Common source names → canonical names

| Source name (any case) | Canonical | Note |
|---|---|---|
| `question`, `questionText`, `prompt`, `q`, `title` | `stem` | `question` is accepted as is; rename the others |
| `options`, `answers` (an array of choices), `alternatives` | `choices` | ⚠ `answers` as a *key* (a string) is the answer key, not choices |
| `option_a` … `option_d`, `A`/`B`/`C`/`D` columns | `choices: [a, b, c, d]` | Keep the order |
| `answer`, `key`, `correct_option`, `right_answer`, `solution` | `answer` | A letter, the text or an id |
| `correct_index` (0-based) | `answer: "ABCD"[i]` | Convert the index to a letter |
| `explanation`, `rationale`, `reason`, `feedback`, `solution_text` | `rationale` | |
| an array of explanation paragraphs | `rationale: paras.join("\n\n")` | |
| option `feedback`, `why`, `explanation`, `distractor_rationale` | choice `rationale` | |
| `summary`, `key_point`, `bottom_line`, `takeaway` | `takeaway` | |
| `tip`, `mnemonic`, `pearl`, `clinical_pearl`, `remember` | `pearl` | |
| `references`, `sources`, `citations`, `bibliography`, `source` | `references` | An array of strings or objects (3.4). Split one long text field into one entry per source |
| `category`, `subject`, `section`, `domain` | `subject` | |
| `subcategory`, `topic`, `chapter`, `objective` | `topic` | |
| `level`, `difficulty` (1/2/3) | `difficulty` | 1 → EASY, 2 → MEDIUM, 3 → HARD |
| `type: "multiple"` / `"checkbox"` | (SATA: more than one correct answer) | |
| `type: "true_false"` | `choices: ["True", "False"]` | |
| `type` other than multiple choice (essay, matching, fill-in) | **leave it out** | These can't be imported |

### 7.3 Reviewlution exports
These import **unchanged** (`subjectName`, `topicName`, `correctChoiceIds`, `itemType`, `ngnLayout` and so on are all understood). Extra fields like `timesSeen` or `correctAnswerText` are ignored. NGN items are skipped on purpose.

### 7.4 Explanation API (`views`) → merge into questions
Some APIs return explanations separately from the questions, keyed by question id:

```json
{ "data": { "views": { "<questionId>": {
  "takeaway": "…", "correct": ["paragraph", "…"], "pearl": "…",
  "strategy": { "kind": "RECALL", "label": "…" },
  "options": [ { "key": "<choiceId>", "text": "…", "verdict": "correct", "why": "…" } ],
  "figure": null, "references": []
} } } }
```

| View field | Canonical | Note |
|---|---|---|
| view key | matches question `id` | |
| `takeaway` | `takeaway` | |
| `correct` (array of paragraphs) | `rationale` = paragraphs joined with `"\n\n"` | ⚠ **Never** copy it to `correct` (the answer key) |
| `pearl` | `pearl` | |
| `strategy` | `strategy` | Already in the right shape |
| `options[].key` | choice `id` | Match on this |
| `options[].why` | choice `rationale` | |
| `options[].verdict == "correct"` | choice `"correct": true` | Only if the question has no answer key yet |
| `references` | `references` | Copy as is if they're strings or objects; map other shapes to 3.4 |
| `figure` | — | Not displayed. Add a figure as an `imageUrl` if needed. |

Inline `<b>` in these fields is fine; the app renders it.

### 7.5 Converter template (Node.js)
Adjust the field names in the `q` object, and the choice and answer lines, to fit the source. Run it with `node convert.js in.json out.json`.

```js
const fs = require('fs');
const [, , inFile, outFile] = process.argv;
const src = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const list = Array.isArray(src) ? src : (src.questions || src.items || src.data || []);
const L = 'ABCDEFGH';

const out = list.map((r, n) => {
  // Choices: from an array, or from option_a…option_h columns.
  let choices = r.options || r.choices ||
    ['a','b','c','d','e','f','g','h'].map(k => r['option_' + k]).filter(v => v != null && v !== '');
  choices = choices.map(c => typeof c === 'string'
    ? { text: c.replace(/^\s*[A-H][.)]\s+/, '') }          // drop "A. " prefixes
    : { id: c.id ?? undefined, text: String(c.text ?? c.label ?? '').replace(/^\s*[A-H][.)]\s+/, ''),
        correct: c.correct === true || c.isCorrect === true || undefined,
        rationale: c.feedback || c.why || c.explanation || undefined });

  // Answer: a letter, a 0-based index, or the text.
  let answer = r.answer ?? r.key ?? r.correct_option;
  if (typeof r.correct_index === 'number') answer = L[r.correct_index];

  const q = {
    id: r.id != null ? String(r.id) : undefined,
    stem: r.question || r.questionText || r.prompt || r.stem,
    subject: r.category || r.subject || undefined,
    topic: r.subcategory || r.topic || undefined,
    difficulty: ({ 1: 'EASY', 2: 'MEDIUM', 3: 'HARD' })[r.level] || r.difficulty || undefined,
    tags: r.tags || undefined,
    choices,
    answer: choices.some(c => c.correct) ? undefined : answer,
    rationale: Array.isArray(r.explanation) ? r.explanation.join('\n\n') : (r.explanation || r.rationale || undefined),
    takeaway: r.takeaway || r.summary || undefined,
    pearl: r.pearl || r.tip || r.mnemonic || undefined,
    strategy: r.strategy || undefined,
    references: [].concat(r.references || r.sources || r.citations || []).filter(Boolean),
  };
  if (!q.references.length) delete q.references;
  if (!q.stem || q.choices.length < 2 || (q.answer == null && !q.choices.some(c => c.correct)))
    console.warn('Check item', n, q.id || q.stem?.slice(0, 50));
  return q;
});

fs.writeFileSync(outFile, JSON.stringify({ $schema: './schema.json', questions: out }, null, 2));
console.log(out.length, 'questions written');
```

To merge an explanation `views` response (7.4) into questions you already have:

```js
function mergeViews(questions, views) {
  for (const q of questions) {
    const v = views[q.id]; if (!v) continue;
    if (v.takeaway) q.takeaway = v.takeaway;
    if (Array.isArray(v.correct) && v.correct.length) q.rationale = v.correct.join('\n\n');
    if (v.pearl) q.pearl = v.pearl;
    if (v.strategy) q.strategy = v.strategy;
    if (Array.isArray(v.references) && v.references.length) q.references = v.references;
    const byKey = Object.fromEntries((v.options || []).map(o => [o.key, o]));
    q.choices = q.choices.map(c => {
      const o = byKey[c.id]; if (!o) return c;
      return { ...c, rationale: o.why || c.rationale };
    });
  }
  return questions;
}
```

### 7.6 Databases (SQL)
Choices usually live in their own table. Export one row per question with its choices gathered into an array, then save it as JSON:

```sql
-- PostgreSQL
SELECT q.id, q.stem, q.rationale, q.subject, q.topic, q.difficulty,
       json_agg(json_build_object('id', c.id, 'text', c.text,
                'correct', c.is_correct, 'rationale', c.feedback) ORDER BY c.position) AS choices
FROM questions q JOIN choices c ON c.question_id = q.id
GROUP BY q.id;
```

SQLite: use `json_group_array(json_object(...))` the same way. Always order the choices by their stored position.

### 7.7 Spreadsheets / CSV
Recommended columns: `id, subject, topic, difficulty, stem, A, B, C, D, answer, rationale, why_A, why_B, why_C, why_D, takeaway, pearl, strategy_kind, strategy_label, references`. Convert each row with the template in 7.5 (map `A`…`D` to `choices`, `why_A`… to each choice's `rationale`, and split `references` on line breaks into one string per source). Keep line breaks inside cells as `\n`.

### 7.8 Common conversion mistakes
- A letter answer that counted from a list *before* filtering out empty options. Letters must match positions **in the output file**.
- 0-based and 1-based indexes mixed up.
- Choice prefixes ("A. ", "(b)") left in the text.
- HTML entities (`&amp;`, `&#39;`) left in stems. Decode them, because stems aren't formatted.
- One explanation pasted into every choice. Leave the choice reasons empty instead.
- Duplicate ids across files after merging several sources.

---

## 8. Generating a new set

### 8.1 Plan first
Before writing, decide:

| | Example |
|---|---|
| Subject / topics | Pharmacological and Parenteral Therapies → Anticoagulants, Insulin, Dosage Calculation, IV Therapy |
| Count per topic | 10 each |
| Difficulty mix | 20% EASY, 50% MEDIUM, 30% HARD (nursing leans to MEDIUM and HARD; see 4.9) |
| Strategy mix | Spread across the CJMM steps, plus PRIORITIZATION, SAFETY, CALCULATION, and some RECALL. Add DELEGATION and SCOPE for Management of Care |
| SATA share | 10–20% for nursing, because select-all-that-apply items are common on the NCLEX; 0–10% elsewhere |
| Level | L3 |
| Id prefix and starting number | `PPT-ANTICOAG-0001` |
| Source material | Textbook chapter, notes or guidelines to follow. These become the `references`, so note the edition |

### 8.2 Content rules
- **Accuracy first.** Every correct answer must be supported by standard references for the field, and those references go in `references` (4.10). Write the rationale from the source. If you're unsure, leave the question out or flag it; never guess.
- **One concept per question.** Spread the questions across the concepts in the plan, and don't ask the same fact twice in one set.
- **Mix where the correct answer is.** Across a set, the correct letter should be spread roughly evenly (shuffling is on by default, but order-locked questions keep their order).
- **Original wording.** Don't copy questions word-for-word from published exams or other question banks.
- **Neutral, inclusive language.** Use the bank's term for the person cared for ("the client" in nursing, 4.11) and "they", and avoid stereotypes in scenarios.
- **Units and numbers** follow the exam the bank targets. The NCLEX uses US conventional lab units (for example glucose in mg/dL) and metric doses, with weight in kg. Add SI units in brackets only when your learners need them.

### 8.3 Work in batches
1. Generate 10–20 questions per batch, one topic at a time.
2. Self-check each batch against section 9.
3. Look for duplicates against the existing bank (the same concept and the same correct answer).
4. Have a person who knows the subject review it before it goes into the main bank.

### 8.4 Upgrading an existing bank to L3
Do this per question, keeping the stem, choices and answer **unchanged**:
1. Add a reason to any choice that has none (4.3).
2. Shorten the rationale so it explains the principle and doesn't repeat the choice reasons (4.4).
3. Add a takeaway (4.5), then a pearl only if it adds something new (4.6), then a strategy (4.8).
4. Add references (4.10). While you do, check the answer and rationale against the source. If the source disagrees with the key, **don't change the answer quietly**: flag the question for review.
5. Keep the `id`. Leave out anything you're unsure about.

---

## 9. Checklist before import

**File**
- [ ] Valid JSON (no trailing commas; backslashes doubled; quotes inside strings escaped as `\"`).
- [ ] An object with `"$schema"` and `"questions"`, or a plain array.
- [ ] A question file with a top-level `files` array keeps its questions under `questions`; otherwise it's read as a set file.

**Set files (if you publish one, 1.1)**
- [ ] Every path in `files` and `images` opens. Paths are relative to the set file, or full `https://` links.
- [ ] Image paths inside each question file are relative to that question file.
- [ ] No entry is another set file; there are 50 files or fewer.
- [ ] Every question has a stable `id`.

**Each question (needed for import)**
- [ ] A `stem` (or an image).
- [ ] 2 or more choices, each with text or an image.
- [ ] An answer that resolves to a choice; for SATA, every correct choice is marked.
- [ ] `itemType` is missing or `MCQ`; `ngnLayout` is missing or `null`.
- [ ] No question-level `correct` field holding rationale text.

**Each question (quality)**
- [ ] Exactly one best answer (unless it's SATA), and it's factually right.
- [ ] Choices are parallel and similar in length; no "A. " prefixes; no Markdown in stems or choices.
- [ ] Every choice reason gives a reason and doesn't start with "Correct" or "Incorrect".
- [ ] The rationale explains the principle and doesn't repeat the correct choice's reason.
- [ ] The takeaway is one reusable sentence; the pearl is worded differently from the takeaway.
- [ ] `strategy.kind` comes from the list in 4.8; a `CJMM_STEP` label starts with the step name.
- [ ] Across the set, the correct letters are spread roughly evenly and no single choice position dominates.
- [ ] Subject and topic are spelled exactly like the rest of the bank.
- [ ] References are real and specific (edition, chapter), the answer and rationale agree with them, and nothing in them is invented.
- [ ] Nursing banks: wording follows 4.11 (client, generic drug names, safe dose notation, no easy "notify the HCP").
- [ ] The `id` is unique across all files.

**Import report skip reasons**

| Skip reason | Fix |
|---|---|
| Missing stem | Add `stem` |
| Fewer than 2 choices | Add choices, or check that choice texts aren't empty |
| No valid correct answer | The answer letter, id or text doesn't match a choice; check the letter positions and the exact text |
| Item type "…" not supported | Only multiple-choice questions import |
| Next-gen (NGN) layout not supported | Leave the question out |
| Not a question object | Remove stray strings or arrays from the list |

---

## 10. Prompt templates

### Generate a new set
```
Read QUESTION-GUIDE.md. Write {N} level-L3 questions as a JSON file
({ "$schema": "./schema.json", "questions": [...] }).
Subject: {an NCLEX Client Needs subject from 4.9}. Topic: {topic}. Ids start at {PREFIX-0001}.
Exam: {NCLEX-RN / NCLEX-PN / other}. Follow the wording rules in 4.11.
Difficulty mix: {e.g. 2 EASY, 5 MEDIUM, 3 HARD}. Four choices each, "correct": true on the answer.
Strategy kinds: {e.g. mostly CJMM_STEP and PRIORITIZATION, 2 SAFETY} (section 4.8).
Source to follow: {notes / chapter / none}.
Follow sections 4 and 8.2. Base each answer and rationale on a real source and cite it in
"references" (section 4.10); never invent a reference, edition or page. Leave out any question
you can't support.
Run the section 9 checklist, then list any items you flagged as uncertain or couldn't source.
```

### Check answers against references
```
Read QUESTION-GUIDE.md, sections 4.10 and 9. For each question in {file}, check the answer key,
the rationale and the choice reasons against its "references" (or against standard references
for the field when there are none). Don't edit the file. Report a table:
id | status (supported / unsupported / disagrees / no references) | what's wrong | source.
```

### Convert an existing file or database export
```
Read QUESTION-GUIDE.md, section 7. Here is a sample of my data: {paste 2–3 records or the table schema}.
1) Show the field mapping table (source → canonical) and anything that can't be mapped.
2) Write a Node.js converter based on 7.5 for the whole file.
Keep the original wording. Don't add new content in this step.
```

### Upgrade to L3
```
Read QUESTION-GUIDE.md, sections 4 and 8.4. For each question in {file}, keep id, stem,
choices and answer exactly as they are. Add missing choice reasons, then a takeaway, pearl,
strategy and references (4.10; never invent one). Return the full file, a short list of questions
you left unchanged and why, and any question whose answer key disagrees with its source.
```

### Review a set
```
Read QUESTION-GUIDE.md. Review {file} against section 9 and section 4 (including 4.11 for nursing).
Report problems as a table: id | problem | suggested fix. Don't rewrite the file.
```
