# CopySpeech-Hermes

Reads each new completed assistant reply aloud through the running CopySpeech app, and gives you playback controls: a play button on every reply, a play icon on every Thought block, a Read aloud pill on any text you select inside a reply, and a playback bar above the chat input.

## Play a reply

Hover a reply and click the speaker button in its action row, beside Copy and Read aloud. While CopySpeech reads that reply, the button shows a stop square and clicking it stops the reading. The button reads the reply's rendered text; code blocks and reasoning are not read. Paths, commands, and flags are spelled out for speech (for example `bun test/captions.mjs` reads as "bun test slash captions dot mjs"), and Markdown headings get a sentence pause.

## Play a thought

Every Thought block has a small play icon in its header, beside the Thought label and timestamp. Click it and CopySpeech reads the thought aloud. If the Thought is collapsed, the click expands it first, so captions and follow have the reasoning text to work with. A thought read reads the whole thought, skips fenced code blocks, and ignores the reply excerpt and section skip settings. While it plays, the icon shows a stop square and clicking it stops the reading.

## Read aloud on selection

Select text inside a reply and a small **Read aloud** pill appears above the selection. Click it and CopySpeech reads only the selected words. The caption highlight keeps painting inside the former selection. Escape, a scroll, or clearing the selection removes the pill.

## Double-copy selected text

Select text inside a reply and press Ctrl+C twice within CopySpeech's double-copy window (1.5 seconds by default). CopySpeech reads it once. The plugin detects the same double-copy and follows CopySpeech's reading with the gliding pill over the selected words, even when **Glide between words** is off. It does not send its own `/speak`, and the playback bar does not control this reading because the CopySpeech desktop trigger started it; pause or stop it in CopySpeech. The plugin's follow runs only while **Read aloud on selection** is on.

## Playback bar

While a reading this plugin started is playing, a small bar sits at the top left of the chat input, inside the composer outline:

- **Pause / resume** the reading.
- **Back 5 seconds** and **forward 5 seconds**.
- **Stop** the reading.
- **Show the spoken word**: scrolls the reply so the spoken line sits in view.

The bar works for automatic reads too, and it follows a pause made in the CopySpeech window. The palette command **CopySpeech: Stop reading** stops the current reading.

## Settings

Settings → Plugins → CopySpeech.

- **Read new replies aloud** – off by default.
- **Skip bullet points and sections** – off by default. Automatic and play-button reads skip headings, bullet and numbered items, horizontal rules, and table rows. The text under a heading still reads. Selection reads always read in full.
- **Read only part of the reply** – on by default. Reads top, bottom, or both. Automatic and play-button reads follow it. Selection reads always read in full.
- **Paragraph counts** – 1 to 20 for top and bottom.
- **Highlight spoken words** – on by default. Highlights the word CopySpeech speaks inside the reply. Works for automatic reads, play-button reads, and selection reads.
  - **Glide between words** – off by default. Shown only with highlight on. Moves one pill from word to word instead of switching the highlight.
- **Follow playback** – off by default. Scrolls the reply to keep the spoken word in view. Works with highlights off.
- **Show play buttons on replies and thoughts** – on by default.
- **Read aloud on selection** – on by default. Shows the Read aloud pill and follows CopySpeech when you double-copy selected reply text.

Changes apply only when you press **Save**. The page shows **Unsaved changes** with Save and Cancel until then. Cancel discards unsaved edits. Replies keep using the saved values until you Save.

Save writes only the fields you changed, compared with the stored settings. An edit that you change back to the saved value is dropped.

Palette command `CopySpeech: Toggle auto-read` saves at once and changes only the first setting. It keeps your unsaved edits to other settings. If a palette toggle or another window saves the same value as a pending edit, that edit is dropped. Otherwise your pending edit wins on Save.

## Captions

- Needs CopySpeech running and the reply open in the focused chat. Switching to another chat stops the highlight and the follow, but the reading keeps playing and the bar still retires when it ends. Returning to the reply's chat resumes the highlight.
- Stop (the bar, the reply button, or the palette) cancels the reading in CopySpeech, including a read still queued behind a stop, so no further synthesis runs for it.
- Reads CopySpeech's `GET /status` every 120 ms while a plugin-started reading plays, and while following a double-copy reading. With highlights and follow off, it still polls so the bar retires when the reading ends, but paints nothing. With no reading, it sends no status requests.
- Paints with the CSS Custom Highlight API (`::highlight(copyspeech-word)`). No Hermes source or bundle is patched. Without that API, plain highlights paint nothing; glide and follow still work.
- With glide on, a fixed translucent highlight pill moves between words in one rAF loop. It follows scroll, clips to every ancestor whose overflow hides or scrolls content and to the viewport, and hides when its word scrolls out of view.
- A play-button read paints inside that reply. A selection read paints inside the former selection. A Thought read paints inside that Thought's reasoning body. An automatic read paints inside the reply whose words matched first, and keeps that reply when a newer reply streams during the reading.
- A word whose text changed in place (a Markdown re-render) drops its highlight and aligns again on the next poll. The plugin does not throw on it.
- Finds the reply's text in the assistant message, skipping reasoning blocks and code blocks. A Thought read aligns against the expanded reasoning body instead, skipping its code blocks.
- Ends when CopySpeech reports the reading inactive twice after a live report. A live report keeps the run going even when its words do not match. Sixty seconds with no report from CopySpeech also ends it. Clears on stop or on disable.

## Follow playback

- Scrolls the reply's own scroll box, found from the word's ancestors. No Hermes selector.
- Scrolls only when the spoken word leaves the middle band (15–82 % of the box). It moves the line to 34 %.
- Smooth scrolling. Reduce Motion makes the move an instant jump, even where the page sets smooth scrolling.
- Pauses for 5 s on a wheel, a scroll key, a touch anywhere in the reply, or a mouse press on the scroller's own box (its scrollbar, or background no child covers).
- A touch on a word pauses follow, because a touch can start a scroll. A mouse press on a word does not.
- Does not scroll while a text selection in the reply is active. Clearing the selection lets it resume.
- Turning Follow on or off mid-reading applies at the next status poll (about 120 ms).

## Install

Requirements:

- Requires CopySpeech v0.2.16 or later, running (its local control server listens on 127.0.0.1:43117). The plugin calls `/health`, `/status`, `/speak`, `/stop`, `/pause`, `/resume`, and `/seek`.
- Bun for the build, and Node for the tests. Run `bun install` once to get the test dependency, `jsdom`.

Clone this repo, then create a junction so the app loads the repo file in place. Set `-Target` to the folder where you cloned it:

```
New-Item -ItemType Junction -Path "$env:LOCALAPPDATA\hermes\desktop-plugins\copyspeech-hermes" -Target "C:\path\to\CopySpeech-Hermes"
```

The junction folder must stay named `copyspeech-hermes`. That name is the plugin id (`src/constants.js`).

The source lives in `src/`. After any edit, run `bun build.mjs` from the repo root. The build writes `plugin.js`, the one file the app loads, and the app reloads it. Load errors appear in `desktop.log` as `runtime load failed (copyspeech-hermes)`.

Tests: `node plugin.test.mjs` from the repo root. The test first checks that `plugin.js` and `test/under-test.mjs` match a fresh build, and it fails when they do not.

## Double playback rule

If Hermes's own "Read replies aloud" is on, both readers speak. The plugin skips every automatic reply while that setting is on. Turn the built-in setting off to use this plugin. The built-in per-message **Read aloud** button plays through Hermes's own ladder, not CopySpeech's controls; the plugin's speaker button beside it plays through CopySpeech.

## Limits

- Captions match on text. A reading that CopySpeech runs for other text paints nothing.
- Two windows on one chat may race on a claim. The window is small.
- CopySpeech must run. If it does not, the plugin shows one error toast.
- A reply that scrolls far out of view can unmount; its captions then stop while the audio continues. Follow playback keeps the reply mounted.
- The built-in Read aloud button and a plugin reading can overlap, because Hermes cannot see CopySpeech's playback. CopySpeech queues them.
