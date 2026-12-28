<h1 align="center">🎛️ Studio Pro MCP</h1>

<p align="center"><b>Fender Studio Pro 8 · Studio One</b><br>Ask about your mix. Preview the changes. Keep control of the session.</p>

<p align="center">
  <a href="https://github.com/luvdoping/studio-pro-mcp/releases/tag/v0.6.0-rc.1"><img alt="v0.6.0-rc.1" src="https://img.shields.io/badge/v0.6.0--rc.1-6840C8?style=for-the-badge"></a>
  <a href="docs/TOOLS.md"><img alt="94 tools" src="https://img.shields.io/badge/94%20tools-146B81?style=for-the-badge"></a>
  <a href="ROADMAP.md"><img alt="Active development" src="https://img.shields.io/badge/Active%20development-137559?style=for-the-badge"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/MIT-34384C?style=for-the-badge"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.ru.md">Русский</a>　 /　 <a href="docs/TOOLS.md">Tools</a> · <a href="ROADMAP.md">Roadmap</a> · <a href="CHANGELOG.md">Changelog</a></p>

Studio Pro MCP connects an AI assistant to your DAW through a local Model Context Protocol server. Ask it to trace a vocal through the mixer, flag duplicate routes or compare two WAV exports. It starts in read-only mode.

> [!NOTE]
> **More updates are coming.** Follow [Releases](https://github.com/luvdoping/studio-pro-mcp/releases) for new versions. Version 0.6.0-rc.1 is a public pre-release with 94 tools; it is not a fully validated production build. [Check the test results](docs/VALIDATION.md) before installing.

## Start with a question

| Question | Tools |
| --- | --- |
| Is the session stopped and are the Inspector streams active? | `live_session_check` for indexed diagnostics, then `inspector_preflight` in full mode for a pair |
| Can I restore an earlier mix? | `live_mix_snapshot` with restore preview, then a confirmed single-use plan. [Migration and examples](docs/RECIPES.md) |
| Where does this vocal go twice? | `live_channels`, `live_routing`, `live_mix_audit` |
| Which insert changes the upper mids? | [One-at-a-time bypass tests](docs/RECIPES.md#chain-audit) with `live_chain_audit` on a disposable copy. Audible playback in full mode. |
| What changed across a processor? | `inspector_compare` for one Windows signal path or `audio_compare_windows` for two WAVs |
| Is the beat tuned below A4 = 440 Hz? | `audio_detect_key`, `audio_detect_chords`, `audio_harmonic_audit` for key, BPM, tuning and aligned stems |
| Are doubles trailing the lead? | `vocal_analyze` on separate exports |
| Which controls are mapped? | `live_plugin_knobs_scan` and `live_plugin_preset` in full mode |
| Which export retained more punch? | `audio_latest_mixdown` and `audio_mixdown_versions` |

[Build and test Windows Inspector and Serum](docs/WINDOWS.md) · [What has been verified](docs/VALIDATION.md)

## 🚀 Try it in a minute

Install Node.js 22 or 24 and Git. Run these commands in a terminal.

```sh
git clone https://github.com/luvdoping/studio-pro-mcp.git
cd studio-pro-mcp
npm ci
npm run demo
```

With a source ZIP, open a terminal in the extracted folder containing `package.json` and start at `npm ci`. The demo needs no DAW, account, Python, audio, or device install.

| Demo finding | What to listen for |
| --- | --- |
| `output_plus_send` · Lead → Group | The channel reaches the group through its output and a send. Check whether the extra path is intentional. |
| `possible_cycle` · Group → Room → Group | Verify the return destination before turning up the send. |
| `solo` · Room | Check whether you are judging the entire mix. |

These are routing clues. Only a listening test or an audio measurement can establish audibility. The audit uses channel indexes by default. Names are opt-in.

## Pick an access level

Set `STUDIO_MCP_MODE` in the MCP client's server environment and restart the server. Modes are cumulative.

| Mode | Tools | When to use it |
| --- | ---: | --- |
| `read` (default) | 32 | Explore saved songs, current routing, levels, inserts and sends. Analyze local WAVs without writing plots. |
| `review` | 33 | Adds `live_mixer_review` for one volume, pan, mute or solo change. Requires a saved document and stopped transport. |
| `full` | 94 | Also exposes direct operations including transport, recording, saves, automation, edits, commands, snapshots and capture. Some direct operations accept confirmation without a preview. Use on a disposable copy first. |

`live_eval` is disabled in every mode. Mode selection restricts the server's tools. Other local processes with access to the device mailbox are outside that boundary. Read [privacy and limitations](SECURITY.md) before connecting an assistant.

## Connect a DAW

1. Launch the DAW once to create a profile. Close it before installing. **Already using another MCP Bridge?** Back up the device, extension, data directory and client configuration. The device and extension use the same IDs as the upstream project. Keep custom installations separate.
2. Run `npm run setup -- --dry-run --yes` to see the profile and client entry. If necessary use `npm run setup -- --profile "path/to/profile"`. Run `npm run setup` for guided installation. The setup wizard can register Claude Code or Claude Desktop with your consent.
3. Restart the DAW. In **Options** (Windows) or **Preferences** (macOS), open **External Devices → Add → studio-one-mcp → MCP Bridge**. For Studio Pro 8 try **None** for both ports. Older hosts may need IAC or loopMIDI. Set `STUDIO_ONE_MCP_MIDI_PORT` to the port name when needed.
4. Open a test song. Run `npm run doctor`. Use the entry printed by setup in a local MCP client that can launch stdio processes. Use one client per mailbox. Restart the client and ask for `studio_guide` and `live_status`.

Example for a client with an `mcpServers` JSON configuration. Replace the path with the absolute path on your machine.

```json
{
  "mcpServers": {
    "studio-pro": {
      "command": "node",
      "args": ["C:/Tools/studio-pro-mcp/src/server.js"],
      "env": { "STUDIO_MCP_MODE": "read" }
    }
  }
}
```

For custom paths set `STUDIO_ONE_PROFILE`, `STUDIO_ONE_SONGS` or `STUDIO_ONE_MCP_HOME`. If overriding the data directory, use the same value during setup and at runtime. The server and device in this release must be installed together. A session mismatch or expired request requires a fresh inspection.

## Three useful first prompts

> Run live_mix_audit with names hidden. Flag possible parallel paths, writing automation, solos and duplicate names. Explain what to verify by ear. Make no changes.

> Compare six seconds of two WAV exports starting at 12 and 24 seconds. Show me the lower-only monitor trims, mono cancellation and Side/Mid between 250 and 2000 Hz. Do not process the files.

> In review mode, read live_channels and preview lowering a unique channel by 1.5 dB. Show me the current and proposed gain. Wait for my approval.

[See exact calls, gain units and interpretation](docs/RECIPES.md). Use `npm run build:audio` for the optional analyzer (Python 3.10+ and pip, Python 3.12 recommended). The macOS build also requires Swift tools for the process tap. For an offline-only analyzer on macOS, create `audio/.venv` and install `audio/requirements.txt` into it.

## Compatibility and status

- Windows checks cover an existing Studio Pro 8 installation, a live master signal, synthetic audio, native IPC and MCP clients. A short two-point gain test passed. Clean installation and real delay compensation remain open. Linux is for offline use and tests.
- Windows loopback can include **all** applications on the output device and can miss exclusive ASIO. Use an exported WAV. A bounce measures a single rendered track and edits the song. An optional Windows VST3 taps the signal inside the host. Control Link scans only mapped controls and can change focus.
- The surface maps up to 256 strips, 16 insert slots and 8 sends per strip. Plug-in control depends on the IDs the host exposes. No universal VST3 or AU support is claimed.
- Use `npm test` for offline tests. See [Contributing](CONTRIBUTING.md) for a reproducible report. Please share only synthetic examples.

Use the source revision matching this guide. Routing now needs the updated MCP Track Edit task. A prior installation may refuse route changes. The 0.5 release retains its 67 tools.

## ⭐ Follow development

This project is maintained as a community fork. Planned improvements and their acceptance tests live in the [roadmap](ROADMAP.md). Check [Releases](https://github.com/luvdoping/studio-pro-mcp/releases) and [Changelog](CHANGELOG.md) for update notes. On GitHub choose **Watch → Custom → Releases** for notifications. Updates are manual. If this saves you a mix recall, a star helps other producers find it.

Before upgrading, read the release notes and back up your installation. For a clean Git checkout use `git pull --ff-only`, `npm ci` and `npm run setup -- --dry-run --yes`. For a changed existing bridge, use `--replace-device` only after backing up both components. Restart the DAW and run `npm run doctor`. The versioned snapshot folders do not import earlier snapshots automatically.

## Credits

Independent, unofficial fork based on [b4blue/fender-studio-mcp at ee95231](https://github.com/b4blue/fender-studio-mcp/tree/ee95231f6b2752c240c3ad2327b9b4654880d08e) by Boris Miljkovic, built on [NeanderthalMan/studio-one-mcp](https://github.com/NeanderthalMan/studio-one-mcp) by Adam Morgan. Original notices retained under the [MIT License](LICENSE). No affiliation with Fender or PreSonus.

---

<h2 align="center">🎧 LUVDOPING</h2>

<p align="center">Music and mixes by LUVDOPING · Maintainer of this community fork</p>

<p align="center">
  <a href="https://t.me/luvdoping"><img alt="Telegram" src="https://img.shields.io/badge/Telegram-167AAF?style=for-the-badge&amp;logo=telegram&amp;logoColor=white"></a>
  <a href="https://www.instagram.com/luvdoping/"><img alt="Instagram" src="https://img.shields.io/badge/Instagram-BB276A?style=for-the-badge&amp;logo=instagram&amp;logoColor=white"></a>
  <a href="https://vk.com/luvdoping"><img alt="VK" src="https://img.shields.io/badge/VK-1265D4?style=for-the-badge&amp;logo=vk&amp;logoColor=white"></a>
</p>

<p align="center">Find LUVDOPING on<br>
  <a href="https://music.yandex.ru/artist/27017677"><img alt="Yandex Music" src="https://img.shields.io/badge/Yandex%20Music-A64E08?style=for-the-badge"></a>
  <a href="https://open.spotify.com/artist/4lr2U4i333QYZgVRmtAi2h"><img alt="Spotify" src="https://img.shields.io/badge/Spotify-117641?style=for-the-badge&amp;logo=spotify&amp;logoColor=white"></a>
</p>
