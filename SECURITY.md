# Privacy and safe operation

Studio Pro MCP is intended for a trusted, single-user workstation. It uses local stdio and a device mailbox. The server does not require a cloud API key. A connected client can still send tool inputs and results to a model provider. A tool call can reveal file paths, names, notes, plug-in settings, endpoint names and routing. A path passed as an argument can be logged by the client even if the result omits it.

## Before connecting a client

- Keep the data folder private, outside Git, shared network drives and sync folders. On Windows the default is `.studio-one-mcp` in the home directory. On macOS it is `Library/Application Support/studio-one-mcp`. Set `STUDIO_ONE_MCP_HOME` consistently for setup and server.
- Treat the device mailbox as privileged. Other local software with access to it can invoke operations independently of MCP tool visibility. Session IDs, expiry and tickets help prevent stale edits. They do not authenticate a person. Require approval in the client before any confirmation.
- Use read mode until the behavior is understood. It restricts published MCP commands. It does not sandbox file access, prevent local logs or disable the underlying device. Never expose the mailbox or this server over a network.
- In full mode a command can edit or save a song, start playback or recording, access a clipboard, change monitoring or write files. Undo is not universal. Use backups and an isolated test session. After a timeout, check the DAW before retrying. Do not edit by hand during bounce or automation.
- Loopback captures the output device and can include unrelated calls, alerts and browser audio. Keep captures private. Prefer short offline WAV excerpts.
- Do not share issue attachments, logs, project files, plug-in binaries, screenshots or presets from real sessions. Use the synthetic demo and describe only sanitized symptoms.

## Reporting problems

For a security problem, use GitHub's private vulnerability report option if available. Otherwise request a private contact channel without including details in public. If a secret was exposed, revoke it before discussing remediation.

Before publishing code, inspect the full staged diff and release inventory. The included checks block common mistakes. Human review is still needed for embedded data, unusual formats and repository history.
