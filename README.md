# Pi Telegram

**English** · [Italiano](README.it.md)

![A winking terminal sends a paper plane to a smiling phone](docs/pi-telegram.svg)

**Same Pi session. Two places to chat.** 📱💻

Step away from your desk without starting over. Send a message from Telegram and your open Pi session replies. Start a conversation in the terminal and the bot sends both your message and Pi’s reply to your phone when it’s done. No Docker or extra model key needed for this.

[🚀 Quick start](#quick-start) · [💬 Chat commands](#chat-commands) · [🤖 More bots](#more-bots) · [👀 Read-only](#read-only) · [🐳 Docker](#separate-docker-session) · [🛟 Help](#need-a-hand)

## Quick start

You’ll need **Pi 1.7.0+**, **Node.js 22.19+**, Git and Bash on the computer running Pi. Herdr is optional.

| Where you run Pi | What to know |
| --- | --- |
| 🐧 Linux | Use your usual terminal, locally or over SSH. |
| 🍎 macOS | Use the same commands as Linux. macOS support is experimental. |
| 🪟 Windows | [Set up WSL](https://learn.microsoft.com/en-us/windows/wsl/install). Install and run Pi and the setup script **inside WSL**, not in PowerShell. Keep your package and tokens in your [Linux home folder](https://learn.microsoft.com/en-us/windows/wsl/filesystems), not under `/mnt/c`. |

### 1. Meet your new bot

Open [@BotFather](https://t.me/BotFather) in Telegram, send `/newbot` and pick a username ending in `bot`. BotFather gives you a **token**: think of it as the bot’s password. Keep it in a password manager.

Open your new bot’s **private chat**. It won’t answer until you connect it. Use a bot just for Pi Telegram, not one that’s already in use by another app. No groups or webhooks needed.

### 2. Install and save the token

If you installed Pi Telegram with a symlink before, see [Switch from a manual install](#switch-from-a-manual-install) first. Open a **shell** on the machine running Pi (not the prompt inside Pi) and run:

```bash
pi install git:github.com/dotCreativeAgency/pi-telegram
pi list
```

Pi installs the package directly from GitHub. No manual `git clone`, symlink or npm install. Use the source as shown, without a version suffix, to receive updates. `pi list` shows the installed folder. Go there; the usual path is:

```bash
cd "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/git/github.com/dotCreativeAgency/pi-telegram"
```

In a **private terminal**, save the token with the same user account that runs Pi, without `sudo`:

```bash
bash scripts/setup-bot.sh
```

Type or paste the token **only when you see `Telegram bot token:`**, then press Enter. The token is visible as you type or paste it by default, even if terminal echo (`ECHO`) was off before you ran the script. Bash doesn’t save what you enter at this prompt in **shell command history**, but the visible token can remain in terminal scrollback or a recording. Never pass the token as an argument or paste it into Pi or Telegram.

The script asks before replacing a saved token. If you already saved the right token, skip this step. To save a token for a named bot without replacing the default bot’s token, add the name:

```bash
bash scripts/setup-bot.sh telegram2
```

**Prefer hidden input?** Run `bash scripts/setup-bot.sh --hide-token` for the default bot or `bash scripts/setup-bot.sh --hide-token telegram2` for the named bot. `--show-token` is still accepted but isn’t needed. Older checkouts or installed versions may behave differently.

#### Config directory permissions

The error `.config must not be writable by other users` is about the folder, **not the token**. For example, mode `775` lets the group write to it. The script warns you before asking for the token. Run this **only if you own `$HOME/.config` and don’t share it on purpose**:

```bash
chmod go-w "$HOME/.config"
```

This removes write access for the group and other users on just that folder, without changing permissions on the files inside it. Don’t use `sudo` or `-R`. Then rerun the setup command for your bot.

<details>
<summary>🔐 Where is my token stored?</summary>

The default bot’s token is in `~/.config/pi-telegram/token`. Named bots go in `~/.config/pi-telegram/bots/`. Tokens are stored in plain text, outside the installed package, with private folders (`0700`) and files owned by you (`0600`). On macOS, token and configuration paths with extended permissions (ACLs) are rejected.

</details>

### 3. Say hello from your phone

> [!IMPORTANT]
> **Full chat can use the same tools and permissions as Pi.** New terminal prompts and replies go to Telegram, and secrets in that text aren’t hidden. Already delivered messages can be copied or forwarded. Just want to check in? Try [read-only mode](#read-only).

1. 💻 **In Pi:** If a bot is already connected in this session, run `/telegram-off`. When Pi is idle, run `/reload`, then `/telegram-on` for the default bot or `/telegram-on telegram2` if you saved that named bot.
2. 📱 **In Telegram:** Pi shows `/pair <code>`. Send that command to your bot’s **private chat**. The code has 10 letters or digits; lowercase works too. Leave out the note about the time limit.
3. 💻 **Back in Pi:** The bot replies with `/telegram-approve <PIN>`. Paste it **only into the Pi terminal**, not Telegram, and only if you started pairing and got the PIN from your bot’s private chat. Send the code and approve the PIN within **5 minutes** of the code appearing. If Pi is busy, wait and retry with the same six-digit PIN before it expires.

That’s it! Send a normal Telegram message, like **“Where did we leave off?”** No `/ask` needed. You only approve once per connection.

## Chat commands

| Where | Command | What it does |
| --- | --- | --- |
| 📱 Telegram | `/help` | See what the bot can do. |
| 📱 Telegram | `/status` | Check the project, model and whether Pi is busy. |
| 📱 Telegram | `/model` | Tap a provider, choose a model, then set its thinking level. |
| 📱 Telegram | `/thinking` | Open the thinking level picker for the current model. |
| 📱 Telegram | `/model <provider/id>` | Switch models by typing the full name instead of using buttons. |
| 📱 Telegram | `/history` | Get the text from the branch you have open in Pi, as numbered chat messages. |
| 📱 Telegram | `/stop` | Interrupt the linked Pi, even if the task started in the terminal. |
| 💻 Pi | `/telegram-off` | Disconnect the bot and stop forwarding. It doesn’t stop a running task or delete messages already sent. |

**Busy Pi?** Telegram messages aren’t queued. Wait until Pi is free and resend. For a request that takes a little while, you may see “typing…” in Telegram. The bot sends the final answer, not a live stream. Direct shell commands (`!…`) and Pi slash commands aren’t run from Telegram; permission prompts stay in the terminal.

**Three taps: provider → model → thinking.** Send `/model` to choose from the providers and models available in your Pi session. After the switch, the same panel shows the thinking levels that model supports. The ✓ marks the active choice. A model without reasoning only shows `off`. To change thinking without switching models, tap **🧠 Thinking** in the menu or send `/thinking`.

Buttons work only in the paired private chat in full chat mode. If a menu has expired or you opened another one, send the command again. Pi needs to be idle for either change. Wait for the panel to show your new choice before sending another prompt, including from the terminal.

**Same conversation:** model and thinking change in the linked terminal too, not in new Pi sessions. Disconnecting doesn’t cancel a model change already in progress. If you switch providers, your next prompt can send existing conversation context to the new provider.

**Going out?** Leave Pi running. Over SSH, Herdr or `tmux` can keep it open when you disconnect. Exiting Pi, switching sessions or running `/reload` disconnects the bot. Pair again to reconnect.

<details>
<summary>📜 What gets sent to Telegram?</summary>

- **New terminal turns:** The bot sends the prompt and the final reply together once Pi finishes. It leaves out Pi commands, direct shell commands, private reasoning and raw tool output. If another extension makes the source of the reply unclear, the bot skips forwarding it.
- **New Telegram turns:** Your message appears in Pi, but the bot doesn’t echo it back; it sends one reply. Very long live replies or terminal turns may come as a text file.
- **History:** Nothing is sent on pairing. `/history` is the only way to request it. It can include messages from **before** pairing, so avoid it if the current branch contains secrets. It sends edited, visible user and assistant text only, not thinking or raw tool output. Long history arrives as numbered messages, a second apart, **not as an attachment**. If there’s no visible text or the snapshot exceeds 8 MiB, you get a notice instead.

</details>

## More bots

One Pi session, one bot. Want two Pi sessions at once? Give each one a different bot from BotFather:

| Bot name | Set it up in the package folder (shell) | Connect it in Pi |
| --- | --- | --- |
| `code` | `bash scripts/setup-bot.sh code` | `/telegram-on code` |
| `research` | `bash scripts/setup-bot.sh research` | `/telegram-on research` |

Open Pi in two terminals and pair each one with its own bot. Don’t reuse a token under another name. Each session keeps its own model, and disconnecting one leaves the other alone.

Names are 1–32 characters long: lowercase letters `a`–`z`, digits, underscores (`_`) or hyphens (`-`). Start with a letter or digit. `status` and `last` are reserved.

## Read-only

Want a window, not a remote control? Use one of these **in Pi** instead of plain `/telegram-on`, then pair as usual. Both use the default bot and don’t pass your Telegram prompts to Pi.

| Start in Pi | What you can see on Telegram |
| --- | --- |
| `/telegram-on status` | `/status`: project, model and whether Pi is busy. |
| `/telegram-on last` | `/status` plus `/last`: the latest finished reply. If Pi is busy, try `/last` again later. |

`/help` lists the available commands. To switch modes, use `/telegram-off` and pair again. **`/last` can show an answer from before you connected.** Long replies are cut short with a note. Don’t use it for conversations with secrets.

## Separate Docker session

🐳 **Optional · Linux only.** This is a separate Pi, not a way to control the Pi you already have open. Skip it if you just want the chat above.

<details>
<summary>Start a separate Pi from Telegram</summary>

You’ll need local Docker that your user can run, access to [OpenCode Go](https://opencode.ai/docs/go/) and a dedicated OpenCode API key. The worker uses `opencode-go/mimo-v2.6-flash`, not your Pi login. See OpenCode Go for current pricing. Turn off **Extra Usage** if you don’t want charges beyond your plan.

1. The local service (the *broker*) uses the **default bot**. Disconnect that bot from interactive Pi with `/telegram-off` before starting. Never run both on the same bot at once.
2. Open the installed package folder from `pi list` and build the image:

   ```bash
   docker build -t pi-telegram-worker:1.7.0 .
   ```

3. In the same folder, start the broker. Enter the key at the hidden prompt, never in Pi or in Telegram:

   ```bash
   bash -c 'IFS= read -rsp "OpenCode API key: " OPENCODE_API_KEY || exit 1; printf "\n"; export OPENCODE_API_KEY; exec node broker.ts'
   ```

4. Pair within **5 minutes**: send the `/pair <code>` shown by the broker to your bot’s private chat. Paste the `/telegram-approve <PIN>` you get back **in the broker’s terminal**, not in Pi or Telegram, and only if you started pairing yourself.
5. Send `/new demo` in Telegram. Wait for **“Worker Telegram pronto”** (worker ready), then try **“Explain how pairing works.”** The demo is a temporary, read-only copy of Pi Telegram’s source code. The worker only gets `read`, `grep`, `find` and `ls`; it can’t see your home folder, the Docker socket or the bot token.

| Telegram command | What it does here |
| --- | --- |
| `/status` | Lists the worker and any interactive Pi status separately. To share **only** project, model and status from interactive Pi, run `/telegram-off`, `/reload`, then `/telegram-observe` in that Pi. |
| `/stop` | Interrupts the worker’s task and keeps the conversation. |
| `/close` | Closes the worker and discards its conversation. Wait for **“Worker Telegram chiuso”** (worker closed). Use `/new demo` to start fresh. |

None of those commands interrupts interactive Pi. Leave the broker running while you need it; it doesn’t restart after a reboot. Stop it with `Ctrl+C` before reconnecting the default bot to interactive Pi.

**Privacy:** The worker may send source code to [OpenCode Go](https://opencode.ai/docs/go/#privacy). Replies go to Telegram and can be copied. Docker doesn’t restrict outbound connections to just the provider, and Docker administrators can read the worker’s key.

</details>

## Need a hand?

| Problem | Try this |
| --- | --- |
| 🔒 Setup stops before asking for the token | If the error mentions `.config`, check [the folder permissions](#config-directory-permissions). |
| ⏰ Code expired | Run `/telegram-off`, then start pairing again. Do the same if someone else tried to pair. |
| 🔇 Bot is quiet | Check the Pi terminal for token or network errors. A polling conflict usually means the bot has a webhook or another app or session is using it. Use a dedicated bot; don’t change another service’s webhook. |
| 💭 No “typing…” | It’s only for regular messages sent from Telegram in full chat, and quick requests may finish before it shows. Pi reports whether Telegram accepted it; not every client shows it. |
| 🔑 Token leaked | Revoke it with [@BotFather](https://t.me/BotFather). Disconnect with `/telegram-off`, save the replacement with the same setup command and pair again. |

### Update or uninstall

When the GitHub branch moves ahead of your installed copy, Pi’s interactive startup shows **Package Updates Available**. Git installs track the default branch, so the notice can also appear for commits that don’t change the package version. Installs pinned to a tag or commit don’t get this notice or advance to later releases.

Disconnect with `/telegram-off` in each connected Pi session, then run in your shell:

```bash
pi update --extensions                                      # all installed packages
pi update git:github.com/dotCreativeAgency/pi-telegram        # only Pi Telegram
```

Run `/reload` when Pi is idle, or start a fresh Pi session, then pair again. On a fresh launch, Pi can show release notes from the [changelog](CHANGELOG.md) under **Extension Updates** after a version bump. The first launch with a changelog records the installed version without showing release notes.

To uninstall, run `pi remove git:github.com/dotCreativeAgency/pi-telegram`, then `/reload` in any open Pi session. Your tokens are stored outside the package and survive updates and removal. If you’re done with the bots, delete their token files and revoke the tokens with BotFather.

### Switch from a manual install

Check your old link with `readlink "$HOME/.pi/agent/extensions/pi-telegram"`. **Only if it’s the symlink you created for Pi Telegram**, remove it with `unlink "$HOME/.pi/agent/extensions/pi-telegram"` before running `pi install`. Leave your old checkout and token files in place. This keeps Pi from loading the extension twice.

## Local tests

From the package folder, run `node --test`. The tests simulate Telegram and Pi sessions; no real token needed.

## Releasing a new version

Bump the SemVer version in `package.json` and add a matching `## [X.Y.Z]` entry to [CHANGELOG.md](CHANGELOG.md). Run `node --test` and merge both changes into `main` in the same commit. Tag the release commit `vX.Y.Z` and push the tag to GitHub so users can install that exact version if needed. Unpinned installs update from `main`; no npm publication is needed.

## License

[MIT](LICENSE).
