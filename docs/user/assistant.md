# The assistant

Ask about an error, a log or a command, and get an answer from a model **you** choose: one running on your own computer (Ollama, LM Studio) or an OpenAI-compatible or Anthropic API with your own key. Setu has no model of its own and no account: nothing is sent anywhere until you set one up.

The assistant is **experimental and off by default**. Turn it on in Settings → Features (`assistant`) or Settings → Assistant. It adds an **Assistant** button to the rail (Classic) and the title bar (Studio), and `Go to the assistant` to the command palette.

![The assistant explaining why nginx failed, with suggested commands and how risky each is](images/assistant.png)

## Setting up a model

Open Settings → Assistant (or **Set up a model** in the Assistant view) and pick a provider:

| Provider | Address | Key | What leaves your computer |
|---|---|---|---|
| **Ollama on this computer** | `http://localhost:11434/v1` | Not needed | Nothing |
| **LM Studio on this computer** | `http://localhost:1234/v1` | Not needed | Nothing |
| **OpenAI** | `https://api.openai.com/v1` | Your OpenAI API key | Questions and the output you attach, to OpenAI |
| **Anthropic** | `https://api.anthropic.com` | Your Anthropic API key | Questions and the output you attach, to Anthropic |
| **Another OpenAI-compatible API** | Any `https://` address (vLLM, llama.cpp's server, OpenRouter, a company gateway…) | If the server needs one | Questions and the output you attach, to that server |

Enter the model's name (for Ollama, a model you pulled, like `llama3.2`), then press **Test**: Setu sends a one-word question and shows the answer, or what went wrong (a wrong address or model name, a refused key).

- Plain `http://` is only accepted for a model on this computer (`localhost`, `127.0.0.1`, `::1`). Anything else must use `https://`, checked against your system's trusted certificates.
- **The API key is kept in the [vault](vault.md)**, never in a settings file, and you are asked to create or unlock the vault to save it. It is saved for that address only: if you change the address, the key is not sent to the new one. It is never shown again; **Remove key** deletes it.
- **Stop using this model** forgets the provider, so nothing more is sent.

## Asking

Type a question and press **Enter** (Shift+Enter for a new line), or start from one of the suggestions.

- **Use terminal output** attaches the active terminal's selection, or its last 80 lines if nothing is selected. The chip above the question says where it came from and how many lines; **×** takes it off. The command palette has `Ask the assistant about this terminal's output or selection` to do this from a terminal.
- The answer streams in as the model writes it. **Stop** ends it.
- Follow-up questions keep the conversation; **New chat** starts again.

## Beside the terminal

You can keep the assistant open next to your terminal instead of switching to its view: press **Ctrl+Shift+A** (Ctrl+Space A with the Vim keys), click **✦ Assistant** in the status bar, or choose `Show or hide the assistant beside the terminal` in the command palette. The same shortcut closes it, as does **×** in its corner.

![The assistant beside an SSH terminal](images/assistant-panel.png)

- The panel always works with the terminal you are looking at: **Use output from db-1** names it, and changes when you switch tabs or panes.
- **Insert** types a suggested command into that terminal without pressing Enter, so you can read it next to the output it is about. Destructive commands still ask first.
- `Ask the assistant about this terminal's output or selection` now opens the panel with the output attached.
- Drag the panel's left edge (or focus it and use the arrow keys) to make it wider or narrower. Setu remembers whether it was open and how wide, on this computer.
- The panel keeps its own conversation, apart from the Assistant view's. The same rules apply to both: nothing is sent until you set up a model, secrets are removed first, and the first question shows exactly what is sent.
- It shows only with the terminals, in both layouts.

## What is sent, and what is not

Before anything is sent, Setu takes out:

- **Secrets**, with the same rules as [work memory](work-memory.md): `PASSWORD=…`, `--token …`, `user:password@` in addresses, `Authorization: Bearer …`, words shaped like API tokens, and config lines like `password: …` or `api_key = …`. Each becomes `[redacted]`.
- **Private keys**: a whole `-----BEGIN … PRIVATE KEY-----` block becomes `[private key removed]`.
- **Host names and IP addresses** (on by default): saved host names and addresses, the full names that start with them (`db1.corp.example`) and any IP address become `[host-1]`, `[host-2]`… The answer shows the real names again, so suggested commands work as they are. Untick **Hide host names and IP addresses** to send them.
- Terminal escape codes and control characters.

**Preview what is sent** shows exactly what would go, including the instructions Setu sends with every question. The first time you ask, Setu shows this preview and asks before sending.

This is done in Setu's Rust core for every request, not in the window. It masks too much rather than too little, but it can only recognise what looks like a secret: read the preview before sending output you are unsure about. Other names in the output (a database name, a user name, a domain that is not a saved host) are sent as they are.

## Suggested commands

The assistant **never runs anything**. Each command in an answer gets a label:

| Label | Means |
|---|---|
| **Only reads** | Status, logs, listings: `systemctl status`, `journalctl`, `ss`, `df` |
| **Makes changes** | Restarts a service, edits a file, installs a package, or a command Setu does not know |
| **Dangerous** | Can destroy data or cut off access: `rm -rf`, formatting a disk, rebooting, flushing the firewall, stopping SSH, force-pushing, piping a download into a shell. The reason is shown under it |

The label is worked out by Setu from the command's words, not by the model, and it errs towards caution.

- **Insert** types the command into the active terminal **without pressing Enter**: read it, edit it if needed, then press Enter yourself. A **Dangerous** command asks once more first. Commands of several lines (a heredoc) can only be copied, since typing them would run the first lines at once.
- **Copy** puts it on the clipboard.

## Privacy, in short

- Off until you turn it on, and nothing is sent until you choose a model.
- A local model (Ollama, LM Studio) keeps everything on your computer.
- With a cloud API, your questions and the output you attach go to that provider, under its terms. Setu keeps nothing: conversations live in the window and are gone when you start a new chat or close Setu.
- `assistant.json` in Setu's config folder holds the provider, address, model name and the hide-host-names choice. Never the key.
