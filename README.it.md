# Pi Telegram

[English](README.md) · **Italiano**

Estensione TypeScript per Pi 1.7.0 e Node.js 22.19+ su Linux. Funziona in una normale sessione interattiva di Pi: Herdr non è necessario. Con `/telegram-on` puoi chattare da Telegram con la sessione Pi già aperta e ricevere nella chat del bot i nuovi prompt del terminale con le relative risposte; se vuoi solo consultare la sessione, usa una [modalità di sola lettura](#sola-lettura-opzionale). Il [servizio opzionale](#4-avvia-e-chiudi-dal-telefono-una-sessione-separata) usa invece un secondo Pi isolato. Ogni modalità si attiva esplicitamente dal terminale.

## 1. Crea un bot dedicato

1. Apri [@BotFather](https://t.me/BotFather), invia `/newbot` e scegli uno username che finisca con `bot`.
2. Salva il token in un gestore di password. Usa questo bot **solo per Pi Telegram e in una sola sessione Pi alla volta**: il collegamento usa il long polling e ignora gli aggiornamenti rimasti in coda prima dell’avvio.
3. Apri la chat privata del bot appena creato. Prima del collegamento non risponderà. Non aggiungerlo a un gruppo e non configurare un webhook.

## 2. Installa e salva il token

Apri una **shell sul computer dove gira Pi**, non il prompt di Pi. Clona il repository, entra nella cartella e crea il link:

```bash
git clone https://github.com/dotCreativeAgency/pi-telegram.git &&
cd pi-telegram &&
mkdir -p "$HOME/.pi/agent/extensions" &&
ln -sT -- "$PWD" "$HOME/.pi/agent/extensions/pi-telegram"
```

Il link fa scoprire l’estensione a Pi, ma non avvia il bot nelle altre sessioni. Se esiste già, verifica dove punta con `readlink "$HOME/.pi/agent/extensions/pi-telegram"`; non sovrascriverlo alla cieca.

Sempre **nella shell, non nel prompt di Pi**, esegui il blocco seguente. Quando richiesto, incolla il token e premi Invio: l’input non viene mostrato né salvato nella cronologia dei comandi.

```bash
bash -c '
  set -eu
  dir="$HOME/.config/pi-telegram"
  install -d -m 700 -- "$dir"
  IFS= read -rsp "Token ricevuto da BotFather: " token
  printf "\n"
  [[ $token =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]] || { echo "Formato del token non valido." >&2; exit 1; }
  tmp=$(mktemp "$dir/token.XXXXXX")
  chmod 0600 -- "$tmp"
  printf "%s\n" "$token" > "$tmp"
  mv -fT -- "$tmp" "$dir/token"
'
```

Il token viene salvato **in chiaro**, fuori dal clone, in `~/.config/pi-telegram/token`. L’estensione richiede un file regolare, di proprietà del tuo utente e con permessi `0600`. Non condividere il token o incollarlo in chat.

## 3. Collega la chat alla sessione Pi interattiva

Dopo l’abbinamento in due passaggi, `/telegram-on` senza argomenti abilita la chat bidirezionale e l’inoltro dei nuovi turni del terminale. I prompt da Telegram usano gli strumenti e i permessi già attivi in Pi.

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

### Sola lettura (opzionale)

Al punto 1 usa uno dei comandi qui sotto al posto di `/telegram-on`. Per cambiare modalità, scollega con `/telegram-off` e ripeti l’abbinamento. In sola lettura i prompt non vengono inoltrati a Pi; `/help` mostra i comandi disponibili.

- **`/telegram-on status`**: abilita solo la consultazione dello stato con `/status` (progetto, modello e stato).
- **`/telegram-on last`**: aggiunge `/last`, che invia solo il testo dell’ultima risposta completata sul ramo corrente, non il ragionamento o gli output grezzi degli strumenti. Se Pi sta ancora lavorando, riprova dopo.

**Privacy:** `/last` è disponibile solo in modalità `last` e può inviare anche una risposta precedente al collegamento. Non usarlo per sessioni con segreti. Le risposte lunghe sono troncate con un avviso. I messaggi possono essere copiati o inoltrati.

## 4. Avvia e chiudi dal telefono una sessione separata

Il servizio usa **lo stesso bot** del collegamento diretto. Non farli girare insieme. Richiede Docker locale accessibile dal tuo utente, accesso attivo a [OpenCode Go](https://opencode.ai/docs/go/) e una chiave API OpenCode. Il worker usa solo OpenCode Go, con modello predefinito `opencode-go/mimo-v2.6-flash` ($0,14 in ingresso e $0,28 in uscita per milione di token a listino). Non serve una chiave OpenAI e non viene riusato il login di Pi. Disattiva **Extra Usage** in OpenCode Go se non vuoi addebiti oltre i limiti inclusi.

1. Nel Pi interattivo esegui `/telegram-off`, poi `/reload`. Se vuoi includere quel Pi in `/status`, esegui **`/telegram-observe`**: condivide solo progetto, modello e stato col servizio locale, non `/last` né la cronologia.
2. In una shell, dalla cartella del progetto, prepara l’immagine Docker:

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
- **Token esposto:** revocalo tramite [@BotFather](https://t.me/BotFather), poi risalvalo con la procedura del punto 2. Non inviare il nuovo token in chat.
- **Disinstalla:** prima `/telegram-off`, poi dalla shell `unlink "$HOME/.pi/agent/extensions/pi-telegram"` e infine `/reload` in Pi. Se non ti serve più, elimina anche il file token e revoca il token presso BotFather.

## Test locali

```bash
node --test
```

I test simulano gli aggiornamenti Telegram e il ciclo di vita della sessione Pi. Non richiedono un token reale.

## Licenza

[MIT](LICENSE).
