# HDR Button

A Windows tray button for turning HDR on and off, with an Edge add-on that switches HDR automatically when you watch HDR titles in the Netflix app.

<p>
  <img src="docs/panel-dark.png" width="280" alt="The tray panel in dark mode: HDR on, turned on for Netflix">
  <img src="docs/panel-light.png" width="280" alt="The tray panel in light mode: HDR off">
</p>

## Features

- **One-click HDR.** Click the tray icon to switch HDR on or off.
- **Automatic HDR for Netflix.** HDR turns on when an HDR title plays full screen, and off again when you're done.
- It only turns off HDR that it turned on itself.

## Install

You'll need Windows 11, an HDR display, and the Netflix app from the Microsoft Store on a plan that includes HDR.

1. Download `windows-hdr-netflix-<version>.zip` from the [latest release](../../releases/latest) and unzip it.
2. Open the folder in File Explorer, right-click an empty spot and choose **Open in Terminal**. Then run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```
   The tray button starts right away and opens with Windows from then on. No admin rights needed.
3. In Edge, open `edge://extensions`, turn on **Developer mode**, click **Load unpacked** and choose `%LOCALAPPDATA%\HDRToggle\Netflix\addon`. Then restart the Netflix app.

If you only want the tray button, skip step 3.

### Build from source

The download from Releases includes ready-made programs. If you'd rather build them yourself, install [Rust](https://rustup.rs), download the source code instead (**Code → Download ZIP**, or `git clone`), and run the same command in its folder. The script sees there are no ready-made programs and builds them first. Tested with Rust 1.100 on the GNU toolchain.

## When HDR switches

| In the Netflix app | HDR |
|---|---|
| An HDR title plays full screen or maximized, with the window in front | On after 1.5 s |
| The window gets smaller or goes behind another window for 10 s | Off |
| The window is minimized or covered for 5 s | Off |
| The title stays paused for 5 minutes | Off |
| You leave the title or close the app | Off |
| You switch HDR yourself | Left alone for that title |

SDR titles never change anything.

## Uninstall

From the project folder (as in Install step 2), run:

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

Then remove **HDR button for Netflix** from `edge://extensions`.

## How it works

```
Netflix app ──► Edge add-on ──► HDRNetflixHost.exe ──► Windows HDR
                                       ▲
                    HDRTray.exe ───────┘  shared settings
```

- **`tray/`**: the tray button (Rust). It switches HDR through the same display API the Settings app uses.
- **`addon/`**: the add-on (plain JavaScript). It reads which titles are HDR from the badges Netflix sends with each title, watches the window and player, and decides when to switch.
- **`helper/`**: a small program Edge starts through [native messaging](https://learn.microsoft.com/microsoft-edge/extensions/developer-guide/native-messaging). It does the actual switching and keeps a log in `%LOCALAPPDATA%\HDRToggle\Netflix\log.txt`.
- **`core/`**: the HDR and settings code the tray button and the helper share.

Everything stays on your PC. The add-on only runs on netflix.com and only talks to the local helper.

## Build and test

```powershell
cargo build --release   # the programs, in target\release
cargo test              # tests for the helper's message handling
.\package.ps1           # the release zip, in dist\
```

The add-on's tests run it in a simulated Netflix page with a virtual clock, using [Node.js](https://nodejs.org):

```powershell
node tests\netflix-hdr.test.js
node tests\background.test.js
```

## Notes

- The add-on depends on how Netflix's site works today, so a change on their side may need an update here.
- After a reload, playback resumes at the nearest keyframe, usually a few seconds early. Netflix's own resume does the same.
- The programs aren't code-signed yet.
- Tested on Windows 11 with one HDR monitor.

For automatic HDR in games, YouTube and video players, see [Smart HDR Manager](https://github.com/VantaCode420/SmartHdrManager).

## License

[MIT](LICENSE). Not affiliated with Netflix or Microsoft.
