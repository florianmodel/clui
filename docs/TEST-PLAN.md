# CLUI manual test plan

Run this after a fresh start (Settings is empty, Your things is empty). Each check lists what to do and what you should see. Note anything that looks wrong, reads oddly, or makes you hesitate. Those are bugs too.

## 1. First launch and start page

- [ ] The start page shows only "What do you want to do?", one input, a paperclip and a mic.
- [ ] Typing shows an arrow instead of the mic; Enter searches.
- [ ] The paperclip opens "A file…", "A folder…", "Recent files and folders". Arrow keys and Escape work.
- [ ] Dropping a file anywhere on the page opens "what can CLUI do with this file".
- [ ] Narrow the window below about 760 px: the sidebar becomes icons, nothing overlaps.
- [ ] Settings → Appearance → Light: every screen below stays readable.

## 2. Connecting AI

- [ ] Settings → Connect → "Sign in with OpenRouter" opens the browser; approving brings you back connected.
- [ ] Cancel while waiting: no error is shown.
- [ ] Disconnect, then do something that needs AI (voice, a tool CLUI has no template for): the "Connect AI" dialog appears on its own.

## 3. Everyday jobs (any tool)

Use real files from your phone and camera, not just test files. Ask in your own words; CLUI should pick a tool, write a job that matches your words, and test it before you use it.

| Try asking | Good result |
| --- | --- |
| "iPhone photo to JPG" | A job named after your request; a HEIC from your phone becomes `IMG_xxxx.jpg`. |
| "make a photo smaller" / "compress a video" | A size or quality slider in %, the result clearly smaller, original name kept. |
| "convert MOV to MP4", "extract audio from a video" | A file that plays in QuickTime / Music. |
| "download a YouTube video" | Paste a link; the video lands on the Desktop. |
| "Word to PDF", "Markdown to Word" | The document opens correctly. |
| Something of your own | Whatever you would really use it for. |

During setup, check:

- [ ] "Try the new jobs?" appears once. It explains the sealed test folder, and "Details" lists the commands.
- [ ] Choose "Try them": a job that failed its test is fixed ("CLUI fixed N jobs. Try them again?") or hidden; it never blocks the whole tool.
- [ ] Choose "Skip": the jobs still appear and still run.

For each run, check:

- [ ] The confirm sheet shows a plain sentence ("CLUI will read … and save the result to Desktop."). "Details" shows the command. Cancel stops quietly.
- [ ] The result screen shows the file, "Open", "Show in Finder", and for one-in-one-out jobs the size change ("12.4 MB → 3.1 MB · 75 % smaller").
- [ ] Running the same job twice never overwrites: the second result is "name 2.jpg".
- [ ] The sidebar shows the job with a spinner and "Running…" while it runs.
- [ ] Back on the job, "Recent" lists the run; "Do it again" fills the form; "Open" opens the result.

## 3b. Self-healing

- [ ] A file type the job doesn't list (for example a RAW photo): it's accepted with "This job may not handle .xyz files. CLUI will try."
- [ ] A run that fails: CLUI looks for a fix on its own ("CLUI is looking for a fix…"), then offers "Try again". A fix that works is kept for next time.
- [ ] A broken tool (e.g. after a Homebrew upgrade): the next run says "CLUI is repairing …" and then works, or explains why it couldn't repair it.

## 4. Things that go wrong

- [ ] Drop a file the job can't take (a PDF on "Convert a photo"): a plain message, nothing breaks.
- [ ] Type letters into a number field (if any): an English message, the run button explains what to fix.
- [ ] Start a long video job, click another item in the sidebar: "Stop and leave?" appears; both answers behave.
- [ ] Turn Wi-Fi off and search: a plain "can't reach the internet" message, not a stack trace.
- [ ] Ask for something obscure ("convert a .xyz file"): CLUI says it found nothing useful and offers to try other words.

## 5. Assistant and made pages

- [ ] Mic → speak a request → the answer is spoken and shown.
- [ ] Ask it to "make a simple timer page": the page appears in Your things with a short title (not "I'll make…").
- [ ] Clicking the page opens its screen in CLUI: "Open page" shows "Opened in your browser"; Rename, Show in Finder and Move to Trash work.

## 6. Start from a file or folder

- [ ] Paperclip → A file… → pick a photo: CLUI suggests photo jobs you have or can add.
- [ ] Paperclip → A folder… → pick a folder of photos: suggestions make sense for many files.
- [ ] Recent files and folders lists what you used.

## 7. Settings

- [ ] Feedback → Write email opens a draft in your mail app.
- [ ] Advanced → Classic mode switches over and back.

## Not covered yet (known gaps)

- ImageMagick and FFmpeg come from Homebrew. A Mac without Homebrew can't add them, and Homebrew upgrades can break one tool while adding another.
- Voice quality: the current voice is a placeholder until the voice pipeline (speech to text, a chat model, then ElevenLabs speech) is built.
