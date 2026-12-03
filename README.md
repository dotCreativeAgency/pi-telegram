# Pi Telegram

**English** · [Italiano](README.it.md)

A TypeScript extension for Pi 1.7.0+ and Node.js 22.19+. Interactive chat uses a regular Pi session; you don't need Herdr. Run it on Linux, on macOS (experimental), or in WSL on Windows. Use `/telegram-on` to chat with your existing Pi session from Telegram and receive new terminal prompts and their replies in the bot chat. If you only want to check in on the session, use a [read-only mode](#read-only-modes-optional). The [optional service](#4-start-and-close-a-separate-session-from-your-phone) runs a second, isolated Pi instance instead. You have to enable each mode explicitly from the terminal.

## 1. Create a dedicated bot

1. Open [@BotFather](https://t.me/BotFather), send `/newbot`, and choose a username that ends in `bot`.
2. Save the token in a password manager. Use this bot **only for Pi Telegram and in one Pi session at a time**. The connection uses long polling and ignores updates that were queued before it started.
3. Open a private chat with your new bot. It won't respond until it's connected. Don't add it to a group or set up a webhook.

## 2. Install the extension and save the token

Open a **shell on the machine running Pi**, not the Pi prompt. On Windows, [install WSL and a Linux distribution](https://learn.microsoft.com/en-us/windows/wsl/install), then install and run Pi and run the setup script inside that distribution. Keep Pi, the package, and the token files [under your Linux home directory](https://learn.microsoft.com/en-us/windows/wsl/filesystems), not under `/mnt/c`.

**Migrating from a manual install?** Before installing the package, check the old link with `readlink "$HOME/.pi/agent/extensions/pi-telegram"`. Only if it is the symlink you created for your old Pi Telegram checkout, remove that link with `unlink "$HOME/.pi/agent/extensions/pi-telegram"` to avoid loading the extension twice. If the path isn't a symlink or points somewhere else, leave it alone. Don't delete the checkout or any token files; you can reuse your saved tokens.

Install the Git package and list the installed packages:

```bash
pi install git:github.com/dotCreativeAgency/pi-telegram &&
pi list
```

`pi list` shows the installed package path. For the usual location, run:

```bash
cd "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/git/github.com/dotCreativeAgency/pi-telegram"
```

If `pi list` shows a different location, change to that exact directory instead. From there, use the same Bash command on Linux and macOS to set up the default bot. If you already have a saved token for the bot, you can skip setup for it.

```bash
bash scripts/setup-bot.sh
```

Paste the BotFather token at the silent prompt and press Enter. Don't pass the token on the command line: input at the prompt isn't displayed or saved in shell history. The script asks for confirmation before replacing an existing token file.

To set up named bots, run the script once per name, using a different BotFather bot for each:

```bash
bash scripts/setup-bot.sh codice
bash scripts/setup-bot.sh ricerca
```

Names must be 1–32 characters long. Use only lowercase ASCII letters (`a`–`z`), digits (`0`–`9`), underscores (`_`), and hyphens (`-`), and start with a letter or digit. `status` and `last` are reserved.

Tokens are stored **in plain text** outside the package directory: `~/.config/pi-telegram/token` for the default bot, and `~/.config/pi-telegram/bots/codice` for `codice` (the same pattern applies to other names). Run setup as the same user who runs Pi, not with `sudo`. The script uses private directories (`0700`) and regular token files owned by your user account (`0600`). On macOS, token and configuration paths with extended ACLs are rejected. Don't share tokens or paste them into a chat.

## 3. Connect the chat to your interactive Pi session

Once you complete the two-step pairing process, `/telegram-on` without arguments uses the default bot for two-way chat and forwards new turns started in the terminal. Prompts from Telegram use the tools and permissions already active in Pi.

> **Before you approve:** In full chat mode, new terminal prompts and replies are forwarded to Telegram. Pairing doesn't send your history. `/history` sends it only on request, but it can include text from before you connected. Don't request it if the active branch contains sensitive data. Delivered messages can remain on Telegram and can be copied or forwarded.

1. Return to the Pi terminal and wait until Pi is idle. If Telegram is already connected, run `/telegram-off`. Enter **`/reload`**, then **`/telegram-on`**. You don't need to restart Pi. On a VPS, you can use Herdr or `tmux` to keep the session running after you disconnect from SSH. Don't run the local service (the broker) with the same bot at the same time.
2. Pi displays `/pair <code>`. The code is 10 letters or digits, with no symbols; lowercase letters work too. Send the command to your bot **in its private chat**, leaving out “entro 5 minuti” (“within five minutes”).
3. The bot replies with `/telegram-approve <PIN>` (6 digits). In full chat mode, **wait until Pi is idle before approving**. Paste the command **only into the Pi terminal, never into Telegram**, and only if you received it in your bot's private chat and started the pairing yourself. If Pi is busy, you can retry with the same PIN once it's idle. Complete both steps within 5 minutes of starting the pairing process. You don't need to repeat them for every prompt.
4. When Pi is idle, send a plain text message in Telegram without `/ask`. The prompt appears in the Pi terminal, but the bot doesn't echo it in Telegram: it sends the reply only once. If Pi is busy, new Telegram prompts aren't queued. Pi uses the model you've already selected; you don't need Docker or an additional OpenCode key.

   If Pi is still working after a short delay, the bot shows Telegram's built-in typing indicator (“sta scrivendo…” in Italian). It stops refreshing the indicator when the final reply is ready, the turn is interrupted, or the connection closes. Your Telegram client may still show it briefly. The bot doesn't stream replies or send progress messages. The indicator is available only in full chat mode.

For each new turn started in the terminal, the bot forwards the prompt text and the final reply once Pi finishes, without streaming partial output. This doesn't include Pi UI slash commands (such as `/telegram-approve`), direct shell commands (`!…`), reasoning, or raw tool output. Secrets typed into a regular prompt aren't redacted.

- **`/status`** shows the connected session's project, model, and status.
- **`/history`** sends the active branch's history only to the approved private chat, in numbered text messages (“Cronologia Pi (1/n)”, “Cronologia Pi (2/n)”, …; “Pi history”). Each message is limited to 3900 UTF-16 code units. The bot waits one second between chunks without showing the typing indicator. The history includes only user and assistant text, reflects context edits, and excludes reasoning and raw tool output. If there's no visible text or the history exceeds **8 MiB**, the bot sends only a notice.
- **`/stop`** interrupts work only in the connected Pi session, even if the prompt came from the terminal.
- **`/telegram-off`**, in the Pi terminal, revokes pairing and stops automatic forwarding. It doesn't interrupt a turn that's already running or retract messages already delivered to Telegram. You'll need to reconnect and approve pairing again after switching sessions or running `/reload`.

You can't run direct shell commands (`!…`) or Pi slash commands from Telegram. Permission requests still appear in the terminal. If another extension adds messages to a turn and Pi can't tell where the reply came from, the bot doesn't forward it.

### Named bots in separate terminals

Run Pi in two terminals. In step 1 above, use `/telegram-on codice` in the first terminal and `/telegram-on ricerca` in the second, instead of plain `/telegram-on`. Complete the same two-step pairing for each: send its code to that bot's private chat and approve the PIN in the matching terminal.

Each Pi instance has one active bot connection and its own pairing state. Both can run at the same time only with distinct Telegram bots: don't save the same bot token under different names. Each Pi instance keeps using its already selected model; choosing a bot doesn't change the model.

### Read-only modes (optional)

In step 1 above, use one of the following commands instead of `/telegram-on`. Both use the default bot. To switch modes, disconnect with `/telegram-off` and pair again. Read-only modes don't forward prompts to Pi. Use `/help` to see the available commands.

- **`/telegram-on status`**: Only lets you check the project, model, and status with `/status`.
- **`/telegram-on last`**: Also enables `/last`, which sends only the text of the latest completed reply on the current branch, without reasoning or raw tool output. If Pi is still working, try again later.

**Privacy:** `/last` is available only in `last` mode and can send a reply from before you connected. Don't use it with sessions that contain secrets. Long replies are truncated and include a notice. Messages can be copied or forwarded.

## 4. Start and close a separate session from your phone

The Docker service (broker) is supported **on Linux only**. The macOS and WSL instructions above are for interactive chat. The broker uses **the default bot**, not a named bot. Don't use that same bot for a direct connection while the broker is running. You'll need a local Docker installation your user account can access, active access to [OpenCode Go](https://opencode.ai/docs/go/), and an OpenCode API key. The worker uses only OpenCode Go and defaults to `opencode-go/mimo-v2.6-flash` (list price: $0.14 per million input tokens and $0.28 per million output tokens). You don't need an OpenAI key, and the worker doesn't reuse your Pi login. Turn off **Extra Usage** in OpenCode Go if you don't want to be charged for usage beyond the included limits.

1. If interactive Pi is using the default bot, run `/telegram-off` there before starting the broker. To include a Pi session in the broker's `/status`, disconnect any bot in that session with `/telegram-off`, then run `/reload` and **`/telegram-observe`**. This shares only the project, model, and status with the local service, not `/last` or the history.
2. In a shell, go to the installed package directory shown by `pi list` (see [section 2](#2-install-the-extension-and-save-the-token)) and build the Docker image there:

   ```bash
   docker build -t pi-telegram-worker:1.7.0 .
   ```

3. Start the service from the same shell. Enter the OpenCode API key when prompted. It won't be displayed or saved in your shell history. Don't paste it into Pi or Telegram.

   ```bash
   bash -c 'IFS= read -rsp "OpenCode API key: " OPENCODE_API_KEY || exit 1; printf "\n"; export OPENCODE_API_KEY; exec node broker.ts'
   ```

4. The broker uses the same two-step pairing process. Complete it within 5 minutes of starting it. Send the `/pair <code>` command displayed by the **service** to your bot's private chat. The code is 10 letters or digits, with no symbols; lowercase letters work too. Paste `/telegram-approve <PIN>` (6 digits) **only into the service's terminal, not into interactive Pi or Telegram**, and only if you received it in your bot's private chat and started the pairing yourself.
5. In Telegram, send **`/new demo`** and wait for “Worker Telegram pronto” (“Telegram worker ready”). Then try: “Explain how pairing works and which tests cover it.” **`/status`** lists interactive Pi and the Telegram worker separately.
6. **`/stop`** interrupts the worker's task but keeps its conversation open. **`/close`** closes the worker even if it's still working. Wait for “Worker Telegram chiuso” (“Telegram worker closed”) to confirm. The worker conversation is held in memory and can't be recovered after `/close`. To start fresh, send `/new demo` again. Neither command affects interactive Pi.

`demo` is a temporary copy of the `pi-telegram` source code created when the service starts. The worker has read-only access to the copy and can use only `read`, `grep`, `find`, and `ls`. It can't access your home directory, the Docker socket, or the Telegram token. The service doesn't restart after a reboot. Leave it running while you need it (on a VPS, you can use Herdr or `tmux`) and stop it with `Ctrl+C` when you're done. To switch back to direct mode, stop the service and run `/telegram-off` followed by `/telegram-on` in interactive Pi.

**Privacy:** Requests to the worker may send source code to OpenCode Go. MiMo-V2.6-Flash doesn't require you to opt in to having your data used for training (see [OpenCode Go privacy](https://opencode.ai/docs/go/#privacy)). Replies are delivered to Telegram and can be copied. Docker doesn't limit outbound network access to just the provider, and Docker administrators can read the worker's API key. Use a dedicated key.

## Disconnecting, revoking access, and troubleshooting

- **Disconnect:** Run `/telegram-off` in the terminal. Running `/reload`, switching sessions, or exiting Pi also closes the connection. Pairing is stored in memory, so you'll need to approve it again to reconnect.
- **Code expired:** Complete both steps within five minutes. If you canceled or someone else tried to pair, run `/telegram-off` and start pairing again.
- **Bot not responding:** Check the Pi terminal for token or network errors. A polling conflict means a webhook or another program or session is using the same bot. Use a dedicated bot instead of changing another service's webhook.
- **No typing indicator?** If a plain text prompt from Telegram is still running after a short delay, check the Pi terminal. The typing indicator diagnostics log once per state change: Pi reports whether Telegram accepted the request (which doesn't guarantee your client will show the indicator) or logs an error or code without sensitive data. No extra messages are sent to the chat.
- **Token exposed:** Revoke it through [@BotFather](https://t.me/BotFather), then save the replacement using the setup command for that bot in section 2. Don't send the new token in a chat.
- **Update:** In a shell, run `pi update git:github.com/dotCreativeAgency/pi-telegram`. In each open Pi session where you want the update, run `/reload` once Pi is idle. If connected, use `/telegram-off` first, then reconnect and pair again after the reload.
- **Uninstall:** Run `/telegram-off` in any connected Pi session, then run `pi remove git:github.com/dotCreativeAgency/pi-telegram` in the shell. Run `/reload` in any open Pi session to unload the extension. Removing the package doesn't delete your saved tokens; if you no longer need them, delete the token files and revoke the tokens through BotFather.

Installing, updating, or removing the package from the shell doesn't change what's loaded in already-running Pi sessions. Run `/reload` in those sessions when you're ready to apply the change.

## Local tests

```bash
node --test
```

The tests simulate Telegram updates and the Pi session lifecycle. They don't require a real token.

## License

[MIT](LICENSE).
