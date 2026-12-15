# AKSHARA

A Linux PDF reader built for focused reading — neural text-to-speech, Pomodoro timer, reading analytics, and a distraction-free interface.

## Features

- **PDF Viewing** — Continuous scroll rendering with lazy page loading, zoom controls, and fit-to-width on open
- **Neural TTS** — Natural-sounding speech via [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M); sentence-level highlighting follows along
- **Pomodoro Timer** — Right-side dock with focus/break cycles, session tracking, and preset durations (15 / 25 / 45 / 50 min)
- **Reading Analytics** — Session history, page dwell times, and per-book progress tracked in a local SQLite database
- **Library** — Left-side dock showing all previously opened documents with progress bars and quick re-open
- **Text Selection & Copy** — Click-drag to select text on the PDF; right-click to copy
- **Auto Theme** — Dark/light mode based on time of day (6 am–6 pm = light); togglable at any time
- **Text Size Toggle** — Cycles S / M / L across the entire UI (toolbar, menus, status bar, panels) with one button
- **Splash Animation** — Logo fades in centred, then travels to the top-left corner as the main window fades in maximized

## Installation

### Prerequisites

- Linux (tested on Ubuntu 22.04+); also runs on Windows
- [uv](https://docs.astral.sh/uv/getting-started/installation/) — it installs a suitable Python (3.10–3.12) for you
- Linux only: the PortAudio library for audio playback — `sudo apt install libportaudio2`
- NVIDIA GPU recommended for fast TTS. On CPU, speech is generated at roughly real-time speed, so expect a pause before each sentence.

### Setup

```bash
git clone https://github.com/shailendrasekhar/akshara.git
cd akshara
uv sync
```

The Kokoro voice model (~330 MB) downloads from Hugging Face the first time you press Read.

### Optional: install as a system app (Linux)

```bash
chmod +x akshara-launcher.sh
sudo ln -s "$PWD/akshara-launcher.sh" /usr/local/bin/akshara   # symlink, not copy: it locates the repo through it
sudo cp akshara.desktop /usr/share/applications/
```

### Optional: add to the Start menu (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File install-windows.ps1
```

This syncs the uv environment and adds an Akshara shortcut to the Start menu; add `-Desktop` to put one on the desktop too. The shortcut runs `main.py` from this folder without a console window, so keep the folder where it is. Pin it to Start or the taskbar from the Start menu. Without a console, output and errors go to `akshara.log` next to the database.

## Usage

```bash
uv run main.py

# Or open a PDF directly
uv run main.py path/to/book.pdf
```

If installed as a system app: launch from the applications menu or run `akshara`.

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Ctrl+O` | Open PDF |
| `← / →` | Previous / next page |
| `Space` | Play / pause TTS |
| `Escape` | Stop TTS |
| `Ctrl+R` | Read current page |
| `Ctrl+Shift+R` | Read selected text |
| `Ctrl+T` | Toggle dark / light mode |
| `Ctrl+Shift+T` | Cycle text size (S → M → L) |
| `Ctrl+Shift+A` | Open analytics |
| `L` | Show / hide library |

## Web version (prototype)

`web/` is a browser-only Akshara: the same reader, voice and focus timer, with nothing to install. PDF.js renders the pages, Kokoro-82M runs inside the browser through [kokoro-js](https://github.com/hexgrad/kokoro/tree/main/kokoro.js) (WebGPU where the browser has it, WebAssembly otherwise), and books and reading history stay in the browser's IndexedDB. Nothing is uploaded.

```bash
uv run web/serve.py          # then open http://127.0.0.1:8000
```

`serve.py` sends the two headers that let the voice use several CPU threads (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless`). Any static host works if it sends them too; without them the WebAssembly voice runs on one thread.

The first time you press play, Akshara asks before downloading the voice: 326 MB on a computer, 92 MB on a phone, once. The system voice (the browser's own speech) needs no download.

Before using the neural voice, Akshara synthesizes a test sentence and checks that it sounds like speech. On some graphics chips WebGPU returns noise instead (seen on an AMD Vega integrated GPU in Edge); there Akshara uses the processor and remembers which GPU failed, so a different GPU is tested afresh. Every sentence is checked the same way, and faulty audio is never played.

Measured in Edge on a Windows laptop (16 threads, AMD Vega integrated GPU, NVIDIA RTX 3080 Laptop GPU), Kokoro fp32:

| Where the voice runs | Speed vs. speaking | First words after pressing play | After jumping to another sentence |
|----------------------|--------------------|---------------------------------|-----------------------------------|
| RTX 3080 (WebGPU) | about 10.8× | under 1 s | about 0.6 s |
| AMD Vega iGPU (WebGPU) | output is noise: not used | | |
| Processor (WebAssembly) | about 1.2× | 1–2 s | about 5 s (a running synthesis can't be interrupted) |

**Laptops with two GPUs:** Edge gives web pages the GPU the browser itself runs on, which by default is the power-saving integrated one; a page asking for the high-performance GPU is ignored. To read on the dedicated GPU, open Windows Settings › System › Display › Graphics, choose Microsoft Edge (or your browser), and set it to High performance, then restart the browser. Edge then uses that GPU for everything, which costs battery when unplugged.

On the processor, fp32 is both cleaner and faster than the smaller q8 model (0.64×), and more threads did not help. While reading there, the voice keeps several cores busy most of the time, so laptop fans will spin up; on the RTX 3080 it works in short bursts, about a tenth of the time. Phones and older computers will be slower than speech, which means pauses between clauses.

| Key | Action |
|-----|--------|
| `Space` | Play / pause |
| `← / →` | Previous / next page |
| `Escape` | Stop |
| Double-click a sentence | Read from there |

URL options for testing: `?device=wasm` or `?device=webgpu` forces where the voice runs (and skips the WebGPU fallback), `?dtype=q8` or `?dtype=fp32` picks the model, `?focus=60` makes a focus round last 60 seconds. To try WebGPU again after a failed check, remove `ak-webgpu-fault` from the site's local storage.

## Project Structure

```text
akshara/
├── main.py                  # Entry point
├── src/
│   ├── main_window.py       # Application window, toolbar, menus
│   ├── pdf_handler.py       # PDF document model (PyMuPDF)
│   ├── pdf_viewer.py        # Continuous-scroll viewer widget
│   ├── tts_engine.py        # Kokoro TTS wrapper
│   ├── splash_screen.py     # Animated splash with logo travel
│   ├── pomodoro.py          # Pomodoro timer panel
│   ├── analytics.py         # Analytics dialog
│   ├── library.py           # Library panel
│   ├── db.py                # SQLite store (sessions, page views, documents)
│   └── ui/
│       └── styles.py        # Stylesheet generator (dark/light, text size)
├── resources/
│   └── icons/               # logo.png
├── web/                     # Browser version (prototype)
│   ├── index.html, styles.css
│   ├── app.js               # Library, reader, player, focus timer
│   ├── sentences.js         # Page text → sentences, with a map back for highlighting
│   ├── tts-worker.js        # Kokoro in a Web Worker
│   ├── store.js             # IndexedDB: books, files, sessions
│   └── serve.py             # Local server with the cross-origin isolation headers
├── pyproject.toml           # Dependencies (uv)
└── uv.lock                  # Pinned versions — commit with dependency changes
```

## Dependencies

Declared in `pyproject.toml`, pinned in `uv.lock`. Add one with `uv add <package>`.

| Package        | Purpose                                         |
| -------------- | ----------------------------------------------- |
| PyQt6          | GUI framework                                   |
| PyMuPDF        | PDF rendering and text extraction               |
| kokoro         | Kokoro-82M neural TTS (brings in PyTorch)       |
| numpy          | Audio array processing                          |
| sounddevice    | Audio playback with pause/resume (PortAudio)    |
| en-core-web-sm | spaCy English model used by Kokoro's phonemizer |
| pyinstaller    | Standalone build (`dev` group, used by build.sh) |

## Uninstall

```bash
sudo rm /usr/local/bin/akshara
sudo rm /usr/share/applications/akshara.desktop
rm -rf .venv   # the uv environment lives inside the repo
```

On Windows, remove the shortcuts with `powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Uninstall`.

## License

MIT
