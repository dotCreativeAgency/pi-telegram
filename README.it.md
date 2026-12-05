# Pi Telegram

[English](README.md) · **Italiano**

![Un terminale fa l’occhiolino e lancia un aeroplanino di carta verso un telefono sorridente](docs/pi-telegram.svg)

**La tua sessione Pi, dal terminale al telefono.** 📱💻

Ti allontani dal computer? Non serve ricominciare. Scrivi su Telegram e ti risponde il Pi che hai già aperto. Se invece scrivi dal terminale, quando Pi ha finito il bot ti manda sul telefono sia il tuo messaggio sia la risposta. Per questa chat non servono né Docker né un’altra chiave per il modello.

[🚀 Avvio rapido](#avvio-rapido) · [💬 Comandi in chat](#comandi-in-chat) · [🤖 Altri bot](#altri-bot) · [👀 Sola lettura](#sola-lettura) · [🐳 Docker](#sessione-docker-separata) · [🛟 Aiuto](#problemi-comuni)

## Avvio rapido

Sul computer dove gira Pi ti servono **Pi 1.7.0 o successivo**, **Node.js 22.19 o successivo**, Git e Bash. Herdr è facoltativo.

| Dove usi Pi | Cosa sapere |
| --- | --- |
| 🐧 Linux | Usa il tuo terminale, in locale o via SSH. |
| 🍎 macOS | Usa gli stessi comandi di Linux. Il supporto per macOS è sperimentale. |
| 🪟 Windows | [Installa WSL](https://learn.microsoft.com/it-it/windows/wsl/install). Installa e avvia Pi ed esegui lo script **dentro WSL**, non in PowerShell. Tieni il pacchetto e i token nella tua [cartella personale di Linux](https://learn.microsoft.com/it-it/windows/wsl/filesystems), non sotto `/mnt/c`. |

### 1. Crea il tuo bot

Apri [@BotFather](https://t.me/BotFather) su Telegram, invia `/newbot` e scegli un nome utente che finisca con `bot`. BotFather ti dà un **token**: è come una password per il bot. Tienilo in un gestore di password.

Apri la **chat privata** con il nuovo bot. Finché non lo colleghi, non ti risponderà. Usa un bot dedicato a Pi Telegram, non uno già in uso in un’altra app. Non servono gruppi né webhook.

### 2. Installa e salva il token

Se avevi usato un link simbolico, leggi prima [come passare dall’installazione manuale a `pi install`](#se-hai-installato-pi-telegram-a-mano). Apri una **shell** sul computer dove gira Pi (non la riga in cui scrivi a Pi) e lancia questi comandi:

```bash
pi install git:github.com/dotCreativeAgency/pi-telegram
pi list
```

Pi installa il pacchetto direttamente da GitHub. Non servono `git clone`, link simbolici o `npm install`. Usa la sorgente come sopra, senza indicare una versione, per ricevere gli aggiornamenti. `pi list` ti mostra la cartella di installazione. Entra in quella cartella: di solito il percorso è questo:

```bash
cd "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/git/github.com/dotCreativeAgency/pi-telegram"
```

In un **terminale privato**, salva il token con lo stesso utente che usa Pi, senza `sudo`:

```bash
bash scripts/setup-bot.sh
```

Digita o incolla il token **solo quando compare `Telegram bot token:`**, poi premi Invio. Per impostazione predefinita il token è visibile mentre lo digiti o lo incolli, anche se l’eco del terminale (`ECHO`) era disattivata prima di avviare lo script. Bash non salva quello che inserisci a questa richiesta nella **cronologia dei comandi**, ma il token visibile può rimanere nel buffer di scorrimento del terminale o in una registrazione. Non passare mai il token come argomento e non incollarlo in Pi o su Telegram.

Lo script chiede conferma prima di sostituire un token già salvato. Se hai già quello giusto, salta questo passaggio. Per salvare il token di un bot con un nome senza sostituire quello del bot predefinito, aggiungi il nome:

```bash
bash scripts/setup-bot.sh telegram2
```

**Preferisci non mostrare il token?** Usa `bash scripts/setup-bot.sh --hide-token` per il bot predefinito o `bash scripts/setup-bot.sh --hide-token telegram2` per quello con un nome. `--show-token` è ancora accettata, ma non serve. Una copia meno recente del repository o del pacchetto installato potrebbe comportarsi diversamente.

#### Permessi di .config

L’errore `.config must not be writable by other users` riguarda la cartella, **non il token**. Per esempio, con i permessi `775` anche il gruppo può scriverci. Lo script te lo segnala prima di chiederti il token. Esegui questo comando **solo se `$HOME/.config` è tua e non la condividi intenzionalmente**:

```bash
chmod go-w "$HOME/.config"
```

Così togli al gruppo e agli altri utenti il permesso di scrivere solo su quella cartella, senza cambiare i permessi dei file al suo interno. Non usare `sudo` né `-R`. Poi ripeti il comando di configurazione del tuo bot.

<details>
<summary>🔐 Dove viene salvato il token?</summary>

Il token del bot predefinito è in `~/.config/pi-telegram/token`. Quelli dei bot con un nome sono in `~/.config/pi-telegram/bots/`. I token sono salvati in chiaro, fuori dal pacchetto, in cartelle private (`0700`) e in file di tua proprietà (`0600`). Su macOS non sono ammessi file dei token o percorsi di configurazione con liste di controllo degli accessi (ACL) estese.

</details>

### 3. Scrivi a Pi dal telefono

> [!IMPORTANT]
> **La chat completa può usare gli stessi strumenti e permessi di Pi.** Le nuove richieste scritte nel terminale e le relative risposte arrivano su Telegram. Eventuali dati riservati in quei testi non vengono nascosti. I messaggi già consegnati possono essere copiati o inoltrati. Se vuoi solo dare un’occhiata, usa la [modalità di sola lettura](#sola-lettura).

1. 💻 **In Pi:** se in questa sessione hai già un bot collegato, usa `/telegram-off`. Quando Pi è libero, usa `/reload`, poi `/telegram-on` per il bot predefinito oppure `/telegram-on telegram2` se hai salvato quel bot con un nome.
2. 📱 **Su Telegram:** copia il comando `/pair <codice>` dal terminale di Pi e invialo nella **chat privata** con il bot. Il codice è di 10 caratteri, tra lettere e cifre; vanno bene anche le minuscole. Non copiare la nota sul tempo a disposizione.
3. 💻 **Di nuovo in Pi:** il bot risponde con `/telegram-approve <PIN>`. Incollalo **solo nel terminale di Pi**, non su Telegram, e solo se hai avviato tu l’abbinamento e hai ricevuto il PIN nella chat privata con il tuo bot. Hai **5 minuti** da quando compare il codice per inviarlo e confermare il PIN. Se Pi è occupato, aspetta che sia libero e riprova con lo stesso PIN di sei cifre prima che scada.

Fatto! Ora puoi scrivere su Telegram, per esempio: **«A che punto eravamo?»** Non serve `/ask`. La conferma si fa una volta sola per collegamento.

## Comandi in chat

| Dove | Comando | A cosa serve |
| --- | --- | --- |
| 📱 Telegram | `/help` | Mostra cosa può fare il bot. |
| 📱 Telegram | `/status` | Mostra il progetto, il modello e se Pi è occupato. |
| 📱 Telegram | `/model` | Tocca un fornitore, scegli il modello e regola il thinking. |
| 📱 Telegram | `/thinking` | Apri i livelli di ragionamento del modello attivo. |
| 📱 Telegram | `/model <provider/id>` | Cambia modello scrivendo il suo nome completo, senza pulsanti. |
| 📱 Telegram | `/history` | Invia il testo del ramo che hai aperto in Pi, in messaggi numerati. |
| 📱 Telegram | `/stop` | Interrompe il lavoro del Pi collegato, anche se la richiesta è partita dal terminale. |
| 💻 Pi | `/telegram-off` | Scollega il bot e ferma l’inoltro. Non interrompe il lavoro in corso e non cancella i messaggi già inviati. |

**Pi è occupato?** I messaggi di Telegram non vengono messi in coda. Aspetta che Pi sia libero e rimanda il messaggio. Se una richiesta richiede un po’ di tempo, su Telegram potresti vedere «sta scrivendo…». Il bot manda solo la risposta finale, non il testo man mano che Pi lo scrive. Da Telegram non puoi eseguire comandi diretti della shell (`!…`) o comandi di Pi che iniziano con `/`. Le richieste di autorizzazione restano nel terminale.

**Tre tocchi: fornitore → modello → thinking.** Invia `/model` e scegli tra i fornitori e i modelli disponibili nella sessione Pi. Dopo il cambio, lo stesso pannello ti propone i livelli di ragionamento del modello. Il ✓ indica la scelta attiva. Se il modello non supporta il ragionamento, vedrai solo `off`. Vuoi cambiare solo il thinking? Tocca **🧠 Thinking** nel menu o invia `/thinking`.

I pulsanti funzionano solo nella chat privata già abbinata e in modalità chat completa. Se il menu è scaduto o ne hai aperto un altro, invia di nuovo il comando. Per cambiare modello o thinking, aspetta che Pi sia libero. Prima di scrivere di nuovo, anche dal terminale, aspetta che il pannello mostri la nuova scelta.

**Stessa conversazione:** modello e thinking cambiano anche nel terminale collegato, ma non per le nuove sessioni Pi. Scollegare il bot non annulla un cambio di modello già in corso. Se cambi fornitore, la prossima richiesta può inviargli anche il contesto della conversazione in corso.

**Vuoi continuare dal telefono?** Lascia Pi in esecuzione. Se ti colleghi via SSH, Herdr o `tmux` possono tenerlo aperto anche dopo che ti sei disconnesso. Se chiudi Pi, cambi sessione o usi `/reload`, il bot si scollega. Per ricollegarlo, ripeti l’abbinamento.

<details>
<summary>📜 Che cosa arriva su Telegram?</summary>

- **Nuovi scambi dal terminale:** quando Pi ha finito, il bot manda insieme la richiesta e la risposta finale. Non invia i comandi di Pi, i comandi diretti della shell, il ragionamento interno o i risultati grezzi degli strumenti. Se un’altra estensione rende poco chiara l’origine della risposta, il bot non la inoltra.
- **Nuovi scambi da Telegram:** il tuo messaggio compare in Pi, ma il bot non te lo rimanda: invia solo una risposta. Il bot può mandare come file di testo una risposta molto lunga a un messaggio di Telegram o uno scambio molto lungo dal terminale.
- **Cronologia:** durante l’abbinamento non viene inviato nulla della cronologia. Per chiederla, l’unico comando è `/history`. Può includere messaggi di **prima** del collegamento: non usarlo se il ramo corrente contiene dati riservati. Invia solo il testo visibile dei tuoi messaggi e delle risposte di Pi, con le eventuali modifiche. Non include il ragionamento interno né i risultati grezzi degli strumenti. Se la cronologia è lunga, arriva in messaggi numerati, a un secondo di distanza l’uno dall’altro, **non come allegato**. Se non c’è testo visibile o la cronologia da inviare supera 8 MiB, ricevi invece un avviso.

</details>

## Altri bot

Un bot per ogni sessione di Pi. Vuoi usare due sessioni insieme? Crea un bot diverso con BotFather per ciascuna:

| Nome del bot | Configuralo dalla shell, nella cartella del pacchetto | Collegalo in Pi |
| --- | --- | --- |
| `codice` | `bash scripts/setup-bot.sh codice` | `/telegram-on codice` |
| `ricerca` | `bash scripts/setup-bot.sh ricerca` | `/telegram-on ricerca` |

Apri Pi in due terminali e abbina ogni sessione al suo bot. Non riusare lo stesso token con un altro nome. Ogni sessione mantiene il suo modello. Se scolleghi un bot, l’altro continua a funzionare.

I nomi devono avere da 1 a 32 caratteri: lettere minuscole da `a` a `z`, cifre, trattini bassi (`_`) o trattini (`-`). Il primo carattere deve essere una lettera o una cifra. `status` e `last` sono riservati.

## Sola lettura

Vuoi solo vedere come va? Usa uno di questi comandi **in Pi** al posto di `/telegram-on`, poi fai l’abbinamento come al solito. Entrambi usano il bot predefinito e non passano a Pi le richieste che scrivi su Telegram.

| Comando da usare in Pi | Cosa puoi vedere su Telegram |
| --- | --- |
| `/telegram-on status` | Con `/status`: il progetto, il modello e se Pi è occupato. |
| `/telegram-on last` | Oltre a `/status` hai `/last`, che mostra l’ultima risposta completata. Se Pi è occupato, riprova più tardi. |

`/help` elenca i comandi disponibili. Per cambiare modalità, usa `/telegram-off` e ripeti l’abbinamento. **`/last` può mostrare una risposta di prima del collegamento.** Le risposte lunghe vengono accorciate, con un avviso. Non usare `/last` per conversazioni che contengono dati riservati.

## Sessione Docker separata

🐳 **Facoltativa, solo su Linux.** Qui avvii un altro Pi: non controlli quello che hai già aperto. Se ti basta la chat descritta sopra, puoi saltare questa parte.

<details>
<summary>Avvia un altro Pi da Telegram</summary>

Ti servono Docker in locale, utilizzabile dal tuo utente, un accesso a [OpenCode Go](https://opencode.ai/docs/go/) e una chiave API OpenCode dedicata. Il worker usa `opencode-go/mimo-v2.6-flash`, non il tuo accesso a Pi. Per i prezzi aggiornati, consulta OpenCode Go. Disattiva **Extra Usage** se non vuoi addebiti oltre a quelli del tuo piano.

1. Il servizio locale (il *broker*) usa il **bot predefinito**. Se il bot è collegato a Pi, scollegalo con `/telegram-off` prima di avviare il servizio. Non usare lo stesso bot per entrambi allo stesso tempo.
2. Entra nella cartella del pacchetto indicata da `pi list` e crea l’immagine Docker:

   ```bash
   docker build -t pi-telegram-worker:1.7.0 .
   ```

3. Dalla stessa cartella, avvia il broker. Scrivi la chiave solo quando te la chiede: non verrà mostrata. Non incollarla mai in Pi o su Telegram:

   ```bash
   bash -c 'IFS= read -rsp "Chiave API OpenCode: " OPENCODE_API_KEY || exit 1; printf "\n"; export OPENCODE_API_KEY; exec node broker.ts'
   ```

4. Completa l’abbinamento entro **5 minuti**. Copia il comando `/pair <codice>` dal terminale del broker e invialo nella chat privata con il bot. Incolla il comando `/telegram-approve <PIN>` che ricevi **nel terminale del broker**, non in Pi né su Telegram, e solo se hai avviato tu l’abbinamento.
5. Invia `/new demo` su Telegram. Aspetta **«Worker Telegram pronto»**, poi prova: **«Spiegami come funziona l’abbinamento.»** La demo è una copia temporanea, in sola lettura, del codice sorgente di Pi Telegram. Il worker ha solo gli strumenti `read`, `grep`, `find` e `ls`. Non può accedere alla tua cartella personale, al socket di Docker o al token del bot.

| Comando su Telegram | Cosa fa qui |
| --- | --- |
| `/status` | Mostra separatamente lo stato del worker e quello del Pi interattivo, se lo condividi. Per condividere **solo** il progetto, il modello e lo stato del Pi interattivo, esegui `/telegram-off`, `/reload` e poi `/telegram-observe` in quel Pi. |
| `/stop` | Interrompe il lavoro del worker e conserva la conversazione. |
| `/close` | Chiude il worker e cancella la sua conversazione. Aspetta **«Worker Telegram chiuso»**. Per ricominciare da zero, usa `/new demo`. |

Nessuno di questi comandi interrompe il Pi interattivo. Lascia il broker in esecuzione finché ti serve: non riparte da solo se riavvii il computer. Fermalo con `Ctrl+C` prima di ricollegare il bot predefinito al Pi interattivo.

**Riservatezza:** il worker può inviare codice sorgente a [OpenCode Go](https://opencode.ai/docs/go/#privacy). Le risposte arrivano su Telegram e possono essere copiate. Docker non limita le connessioni in uscita al solo fornitore del modello, e gli amministratori di Docker possono leggere la chiave del worker.

</details>

## Problemi comuni

| Problema | Cosa fare |
| --- | --- |
| 🔒 Lo script si ferma prima di chiedere il token | Se l’errore cita `.config`, controlla [i permessi della cartella](#permessi-di-config). |
| ⏰ Il codice è scaduto | Usa `/telegram-off`, poi ricomincia l’abbinamento. Fai lo stesso se qualcun altro ha tentato di abbinare il bot. |
| 🔇 Il bot non risponde | Controlla se nel terminale di Pi ci sono errori di token o di rete. Un conflitto di polling di solito vuol dire che il bot ha un webhook o che lo sta usando un’altra app o sessione. Usa un bot dedicato e non modificare il webhook di un altro servizio. |
| 💭 Non vedi «sta scrivendo…» | Compare solo per i messaggi normali inviati da Telegram in chat completa. Se Pi risponde in fretta, può non fare in tempo a comparire. Pi segnala se Telegram ha accettato la richiesta di mostrare l’indicatore, ma non tutte le app di Telegram lo mostrano. |
| 🔑 Qualcun altro potrebbe avere il token | Revocalo con [@BotFather](https://t.me/BotFather). Scollega il bot con `/telegram-off`, salva il nuovo token con lo stesso comando di configurazione e ripeti l’abbinamento. |

### Aggiorna o disinstalla

Quando il ramo su GitHub è più avanti della copia installata, all’avvio interattivo Pi mostra **Package Updates Available**. Le installazioni Git seguono il ramo predefinito, quindi l’avviso può comparire anche per commit che non cambiano la versione del pacchetto. Se hai fissato un tag o un commit, Pi non mostra l’avviso e non passa alle versioni successive.

Usa `/telegram-off` in ogni sessione di Pi collegata, poi esegui nella shell:

```bash
pi update --extensions                                      # tutti i pacchetti installati
pi update git:github.com/dotCreativeAgency/pi-telegram        # solo Pi Telegram
```

Usa `/reload` quando Pi è libero, oppure avvia una nuova sessione, poi rifai l’abbinamento. Dopo un cambio di versione, al successivo avvio con una nuova sessione Pi può mostrare le note del [changelog](CHANGELOG.md) sotto **Extension Updates**. Al primo avvio con un changelog, Pi registra la versione installata senza mostrare le note.

Per disinstallare, usa `pi remove git:github.com/dotCreativeAgency/pi-telegram`, poi `/reload` nelle sessioni di Pi ancora aperte. I token sono salvati fuori dal pacchetto: non vengono eliminati da aggiornamenti o disinstallazione. Se non ti servono più i bot, elimina i relativi file e revoca i token con BotFather.

### Se hai installato Pi Telegram a mano

Controlla il vecchio link con `readlink "$HOME/.pi/agent/extensions/pi-telegram"`. **Solo se è il link simbolico che avevi creato per Pi Telegram**, rimuovilo con `unlink "$HOME/.pi/agent/extensions/pi-telegram"` prima di eseguire `pi install`. Lascia al loro posto la vecchia copia del progetto e i file dei token. Così Pi non carica l’estensione due volte.

## Test locali

Dalla cartella del pacchetto, esegui `node --test`. I test simulano Telegram e le sessioni di Pi: non serve un token vero.

## Pubblica una nuova versione

Aumenta la versione SemVer in `package.json` e aggiungi al [changelog](CHANGELOG.md) una voce `## [X.Y.Z]` con la stessa versione. Esegui `node --test` e integra entrambe le modifiche in `main` nello stesso commit. Crea il tag `vX.Y.Z` su quel commit e invialo a GitHub, così chi ne ha bisogno può installare quella versione esatta. Le installazioni non fissate a un tag o commit si aggiornano da `main`: non serve pubblicare su npm.

## Licenza

[MIT](LICENSE).
