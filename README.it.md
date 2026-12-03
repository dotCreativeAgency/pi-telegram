# Pi Telegram

[English](README.md) · **Italiano**

Estensione TypeScript per Pi 1.7.0+ e Node.js 22.19+. La chat usa una normale sessione interattiva di Pi: Herdr non è necessario. Puoi usarla su Linux, su macOS (supporto sperimentale) o in WSL su Windows. Con `/telegram-on` puoi chattare da Telegram con la sessione Pi già aperta e ricevere nella chat del bot i nuovi prompt del terminale con le relative risposte; se vuoi solo consultare la sessione, usa una [modalità di sola lettura](#sola-lettura-opzionale). Il [servizio opzionale](#4-avvia-e-chiudi-dal-telefono-una-sessione-separata) usa invece un secondo Pi isolato. Ogni modalità si attiva esplicitamente dal terminale.

## 1. Crea un bot dedicato

1. Apri [@BotFather](https://t.me/BotFather), invia `/newbot` e scegli uno username che finisca con `bot`.
2. Salva il token in un gestore di password. Usa questo bot **solo per Pi Telegram e in una sola sessione Pi alla volta**: il collegamento usa il long polling e ignora gli aggiornamenti rimasti in coda prima dell’avvio.
3. Apri la chat privata del bot appena creato. Prima del collegamento non risponderà. Non aggiungerlo a un gruppo e non configurare un webhook.

## 2. Installa e salva il token

Apri una **shell sul computer dove gira Pi**, non il prompt di Pi. Su Windows, [installa WSL e una distribuzione Linux](https://learn.microsoft.com/it-it/windows/wsl/install), poi installa e avvia Pi ed esegui lo script di configurazione dentro la distribuzione. Tieni Pi, il pacchetto e i file dei token [nella tua home Linux](https://learn.microsoft.com/it-it/windows/wsl/filesystems), non in `/mnt/c`.

**Passi da un’installazione manuale?** Prima di installare il pacchetto, controlla il vecchio link con `readlink "$HOME/.pi/agent/extensions/pi-telegram"`. Solo se è il link simbolico che avevi creato per il tuo vecchio checkout di Pi Telegram, rimuovi quel link con `unlink "$HOME/.pi/agent/extensions/pi-telegram"` per evitare di caricare l’estensione due volte. Se non è un link simbolico o punta altrove, lascialo com’è. Non eliminare il checkout né i file dei token: puoi riutilizzare i token già salvati.

Installa il pacchetto Git e mostra l’elenco dei pacchetti installati:

```bash
pi install git:github.com/dotCreativeAgency/pi-telegram &&
pi list
```

`pi list` mostra il percorso del pacchetto installato. Per il percorso consueto, esegui:

```bash
cd "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/git/github.com/dotCreativeAgency/pi-telegram"
```

Se `pi list` mostra un percorso diverso, entra esattamente nella directory indicata. Da lì, usa lo stesso comando Bash su Linux e macOS per configurare il bot predefinito. Se hai già salvato il token per quel bot, puoi saltarne la configurazione.

```bash
bash scripts/setup-bot.sh
```

Quando lo script chiede il token di BotFather, incollalo e premi Invio. Non passare il token sulla riga di comando: quello che digiti al prompt non viene mostrato né salvato nella cronologia dei comandi. Lo script chiede conferma prima di sostituire un file token esistente.

Per configurare bot con un nome, esegui lo script una volta per nome e usa un bot di BotFather diverso per ciascuno:

```bash
bash scripts/setup-bot.sh codice
bash scripts/setup-bot.sh ricerca
```

I nomi devono avere da 1 a 32 caratteri. Usa solo lettere ASCII minuscole (`a`–`z`), cifre (`0`–`9`), trattini bassi (`_`) e trattini (`-`); il primo carattere deve essere una lettera o una cifra. `status` e `last` sono riservati.

I token vengono salvati **in chiaro**, fuori dalla directory del pacchetto: in `~/.config/pi-telegram/token` per il bot predefinito e in `~/.config/pi-telegram/bots/codice` per `codice` (lo stesso schema vale per gli altri nomi). Esegui lo script con lo stesso utente che usa Pi, senza `sudo`. Lo script usa directory private (`0700`) e file token regolari di proprietà del tuo utente (`0600`). Su macOS vengono rifiutati i file token e i percorsi di configurazione con ACL estese. Non condividere i token e non incollarli in chat.

## 3. Collega la chat alla sessione Pi interattiva

Dopo l’abbinamento in due passaggi, `/telegram-on` senza argomenti usa il bot predefinito per la chat bidirezionale e l’inoltro dei nuovi turni del terminale. I prompt da Telegram usano gli strumenti e i permessi già attivi in Pi.

> **Attenzione, prima di approvare:** in chat completa i nuovi prompt e le risposte del terminale vengono inoltrati a Telegram. L’abbinamento non invia la cronologia: `/history` la invia solo su richiesta, ma può includere testo precedente al collegamento. Non richiederla se il ramo attivo contiene dati sensibili. I messaggi ricevuti possono restare su Telegram ed essere copiati o inoltrati.

1. Torna al terminale di Pi e aspetta che sia libero. Se Telegram è già collegato, esegui `/telegram-off`. Digita **`/reload`**, poi **`/telegram-on`**. Non serve riavviare Pi. Su un VPS puoi usare Herdr o `tmux` per lasciare la sessione in esecuzione dopo aver chiuso SSH. Non usare il servizio locale (broker) contemporaneamente con lo stesso bot.
2. Pi mostra `/pair <codice>`: 10 caratteri tra lettere e numeri, senza simboli; vanno bene anche le minuscole. Invialo nella **chat privata del tuo bot**, senza il testo «entro 5 minuti».
3. Il bot risponde con `/telegram-approve <verifica>` (6 cifre). In modalità chat completa, **aspetta che Pi sia libero prima di confermare**. Copia il comando **solo nel terminale Pi, mai su Telegram**, e solo se lo hai ricevuto nella chat privata del tuo bot e hai avviato tu l’abbinamento. Se Pi è occupato, puoi riprovare con lo stesso PIN quando è libero. Completa entrambi i passaggi entro 5 minuti dall’avvio dell’abbinamento. Non serve ripeterli per ogni prompt.
4. Quando Pi è libero, invia un normale messaggio di testo su Telegram, senza `/ask`. Il prompt appare nel terminale di Pi ma il bot non lo ripete su Telegram: consegna la risposta una sola volta. Se Pi è occupato, i nuovi prompt Telegram non vengono accodati. Si usa il modello già selezionato in Pi: non servono Docker né una chiave OpenCode aggiuntiva.

   Se il prompt è ancora in corso dopo una breve attesa, il bot attiva l’indicatore nativo di Telegram «sta scrivendo…». Smette di aggiornarlo alla risposta finale, all’interruzione del turno o alla disconnessione; il client può mostrarlo ancora per qualche istante. Nessuno streaming né messaggio di avanzamento. L’indicatore è disponibile solo in modalità chat completa.

Per ogni nuovo turno avviato dal terminale il bot inoltra il testo del prompt e quello della risposta finale al termine dell’esecuzione di Pi, senza streaming incrementale. L’inoltro non include i comandi slash della UI di Pi (come `/telegram-approve`), i comandi shell diretti (`!…`), il ragionamento o gli output grezzi degli strumenti. I segreti digitati in un normale prompt non vengono oscurati.

- **`/status`** mostra progetto, modello e stato della sessione collegata.
- **`/history`** invia la cronologia del ramo attivo solo nella chat privata approvata, come messaggi di testo numerati («Cronologia Pi (1/n)», «Cronologia Pi (2/n)», …). Ogni messaggio ha al massimo 3900 unità UTF-16; il bot attende un secondo tra un blocco e il successivo, senza mostrare «sta scrivendo…». Include solo il testo di utente e assistente, applica le modifiche al contesto ed esclude il ragionamento e gli output grezzi degli strumenti. Se non c’è testo visibile o la cronologia supera **8 MiB**, invia solo un avviso.
- **`/stop`** interrompe il lavoro del solo Pi collegato, anche se il prompt è partito dal terminale.
- **`/telegram-off`**, nel terminale Pi, revoca l’abbinamento e ferma l’inoltro automatico. Non interrompe un turno già avviato né ritira i messaggi già ricevuti su Telegram. Dopo un cambio di sessione o un `/reload` occorre ricollegarsi e confermare di nuovo.

Da Telegram non puoi eseguire comandi shell diretti (`!…`) o comandi slash di Pi; le richieste di autorizzazione restano nel terminale. Se un’altra estensione aggiunge messaggi al turno e Pi non può distinguere l’origine della risposta, la risposta non viene inoltrata.

### Bot con nome in terminali separati

Avvia Pi in due terminali. Al punto 1 usa `/telegram-on codice` nel primo e `/telegram-on ricerca` nel secondo, al posto di `/telegram-on` senza argomenti. Ripeti lo stesso abbinamento in due passaggi per ciascuno: invia il codice nella chat privata del bot scelto e conferma il PIN nel terminale corrispondente.

Ogni istanza di Pi ha un solo bot collegato e il proprio stato di abbinamento. Le due istanze possono funzionare contemporaneamente solo con bot Telegram distinti: non salvare lo stesso token con nomi diversi. Ogni istanza di Pi continua a usare il modello già selezionato; la scelta del bot non cambia il modello.

### Sola lettura (opzionale)

Al punto 1 usa uno dei comandi qui sotto al posto di `/telegram-on`. Entrambi usano il bot predefinito. Per cambiare modalità, scollega con `/telegram-off` e ripeti l’abbinamento. In sola lettura i prompt non vengono inoltrati a Pi; `/help` mostra i comandi disponibili.

- **`/telegram-on status`**: abilita solo la consultazione dello stato con `/status` (progetto, modello e stato).
- **`/telegram-on last`**: aggiunge `/last`, che invia solo il testo dell’ultima risposta completata sul ramo corrente, non il ragionamento o gli output grezzi degli strumenti. Se Pi sta ancora lavorando, riprova dopo.

**Privacy:** `/last` è disponibile solo in modalità `last` e può inviare anche una risposta precedente al collegamento. Non usarlo per sessioni con segreti. Le risposte lunghe sono troncate con un avviso. I messaggi possono essere copiati o inoltrati.

## 4. Avvia e chiudi dal telefono una sessione separata

Il servizio Docker (broker) è supportato **solo su Linux**. Le istruzioni per macOS e WSL qui sopra riguardano la chat interattiva. Il broker usa **il bot predefinito**, non un bot con nome. Non usare lo stesso bot per il collegamento diretto mentre il broker è in esecuzione. Richiede Docker locale accessibile dal tuo utente, accesso attivo a [OpenCode Go](https://opencode.ai/docs/go/) e una chiave API OpenCode. Il worker usa solo OpenCode Go, con modello predefinito `opencode-go/mimo-v2.6-flash` ($0,14 in ingresso e $0,28 in uscita per milione di token a listino). Non serve una chiave OpenAI e non viene riusato il login di Pi. Disattiva **Extra Usage** in OpenCode Go se non vuoi addebiti oltre i limiti inclusi.

1. Se il Pi interattivo usa il bot predefinito, esegui `/telegram-off` in quel terminale prima di avviare il broker. Per includere una sessione Pi nel comando `/status` del broker, scollega l’eventuale bot con `/telegram-off` in quella sessione, poi esegui `/reload` e **`/telegram-observe`**. Così condividi solo progetto, modello e stato col servizio locale, non `/last` né la cronologia.
2. In una shell, entra nella directory del pacchetto installato mostrata da `pi list` (vedi [punto 2](#2-installa-e-salva-il-token)) e prepara l’immagine Docker:

   ```bash
   docker build -t pi-telegram-worker:1.7.0 .
   ```

3. Dalla stessa shell avvia il servizio. La chiave API OpenCode si inserisce quando richiesta, senza mostrarla o salvarla nella cronologia. Non incollarla in Pi o in Telegram.

   ```bash
   bash -c 'IFS= read -rsp "Chiave API OpenCode: " OPENCODE_API_KEY || exit 1; printf "\n"; export OPENCODE_API_KEY; exec node broker.ts'
   ```

4. Il broker usa lo stesso abbinamento in due passaggi, da completare entro 5 minuti dall’avvio. Invia il `/pair <codice>` mostrato dal **servizio** (10 caratteri tra lettere e numeri, senza simboli; anche minuscole) nella chat privata del tuo bot. Copia `/telegram-approve <verifica>` (6 cifre) **solo nel terminale del servizio, non nel Pi interattivo né su Telegram**, e solo se lo hai ricevuto nella chat privata del tuo bot e hai avviato tu l’abbinamento.
5. Su Telegram invia **`/new demo`**, aspetta «Worker Telegram pronto», poi prova: «Spiegami come funziona l’abbinamento e quali test lo coprono». **`/status`** mostra separatamente il Pi interattivo e il worker Telegram.
6. **`/stop`** interrompe il compito del worker ma lascia aperta la sua conversazione. **`/close`** chiude il worker, anche durante un compito: aspetta «Worker Telegram chiuso» per la conferma. La conversazione del worker è in memoria e non è recuperabile dopo `/close`. Per ripartire da zero, invia di nuovo `/new demo`. Nessuno dei due comandi agisce sul Pi interattivo.

`demo` è una copia temporanea dei sorgenti di `pi-telegram` preparata all’avvio del servizio. Il worker la vede in sola lettura, con i soli strumenti `read`, `grep`, `find` e `ls`, senza accesso alla home, al socket Docker o al token Telegram. Il servizio non riparte dopo un reboot: lascialo in esecuzione (su un VPS puoi usare Herdr o `tmux`) e fermalo con `Ctrl+C` quando hai finito. Per tornare alla modalità diretta, chiudi il servizio e usa `/telegram-off` seguito da `/telegram-on` nel Pi interattivo.

**Privacy:** le richieste al worker possono inviare contenuto dei sorgenti a OpenCode Go. MiMo-V2.6-Flash non richiede il consenso all’uso dei dati per l’addestramento (vedi [Privacy di OpenCode Go](https://opencode.ai/docs/go/#privacy)). Le risposte arrivano su Telegram e sono copiabili. Docker non limita l’uscita di rete al solo provider, e gli amministratori Docker possono leggere la chiave del worker. Usa una chiave dedicata.

## Disconnessione, revoca e problemi comuni

- **Disconnetti:** `/telegram-off` dal terminale. Anche `/reload`, il cambio di sessione e l’uscita da Pi chiudono il collegamento. L’abbinamento è in memoria: per ricollegarti devi confermarlo di nuovo.
- **Il codice è scaduto:** completa entrambi i passaggi in cinque minuti. Se hai annullato o qualcun altro ha tentato l’abbinamento, usa `/telegram-off` e riavvia.
- **Bot senza risposta:** controlla il terminale di Pi per errori di token o di rete. Un conflitto di polling indica un webhook o un altro programma/sessione che usa lo stesso bot. Usa un bot dedicato, invece di cambiare il webhook di un altro servizio.
- **Non vedi «sta scrivendo…»?** Se un normale prompt da Telegram è ancora in corso dopo una breve attesa, controlla il terminale di Pi: con la diagnostica dell’indicatore, Pi segnala una sola volta per cambio di stato se Telegram ha accettato la richiesta (senza garantire che il client mostri l’indicatore) oppure riporta un errore o un codice senza dati sensibili, senza inviare altri messaggi in chat.
- **Token esposto:** revocalo tramite [@BotFather](https://t.me/BotFather), poi salva il nuovo token con il comando di configurazione di quel bot al punto 2. Non inviare il nuovo token in chat.
- **Aggiorna:** dalla shell esegui `pi update git:github.com/dotCreativeAgency/pi-telegram`. In ogni sessione Pi aperta in cui vuoi applicare l’aggiornamento, esegui `/reload` quando Pi è libero. Se il bot è collegato, usa prima `/telegram-off`, poi ricollegalo e ripeti l’abbinamento dopo il reload.
- **Disinstalla:** esegui `/telegram-off` in ogni sessione Pi collegata, poi dalla shell esegui `pi remove git:github.com/dotCreativeAgency/pi-telegram`. Esegui `/reload` nelle sessioni Pi aperte per rimuovere l’estensione anche da quelle sessioni. La rimozione del pacchetto non elimina i token salvati; se non ti servono più, elimina i relativi file e revoca i token presso BotFather.

Installare, aggiornare o rimuovere il pacchetto dalla shell non cambia ciò che è già caricato nelle sessioni Pi in esecuzione. Esegui `/reload` in quelle sessioni quando vuoi applicare la modifica.

## Test locali

```bash
node --test
```

I test simulano gli aggiornamenti Telegram e il ciclo di vita della sessione Pi. Non richiedono un token reale.

## Licenza

[MIT](LICENSE).
