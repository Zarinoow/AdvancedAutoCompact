# Advanced Auto Compact

**[Français](#français) · [English](#english)**

---

## Français

Plugin Claude Code qui **compacte la session pendant que le cache de prompt est encore valide**, juste avant d'atteindre la limite d'utilisation de 5 h ou la limite hebdomadaire.

### Le problème

Lors d'une longue session, la limite de 5 h tombe souvent en plein travail. Quand elle se réinitialise, le cache de prompt (1 h sur les abonnements) a généralement expiré : la première requête renvoie alors **tout le contexte sans cache**, ce qui consomme une grosse part de la nouvelle fenêtre juste pour reprendre.

Ce plugin compacte la conversation *avant* la limite, tant que le cache est chaud : la reprise ne coûte plus que le résumé.

### Fonctionnement

1. **Lecture des limites** : Claude Code ne donne les limites d'utilisation qu'à la *status line*. Le plugin installe un petit enregistreur de status line (qui conserve et enchaîne la vôtre) et stocke le % de la fenêtre 5 h, de la fenêtre hebdomadaire, la taille du contexte et l'expiration du cache.
2. **Décision**, à chaque fin d'outil et à chaque fin de tour :
   - fenêtre 5 h ≥ **98 %** ou fenêtre hebdo ≥ **99 %** ;
   - contexte ≥ **250 000 tokens** (sinon la reprise est déjà bon marché) ;
   - si la limite se réinitialise **avant l'expiration du cache** et **pendant vos heures de travail**, pas de compactage : la reprise se fera à chaud ;
   - si la réinitialisation tombe **hors heures de travail** (ex. 3 h du matin), on compacte quand même pour reprendre le lendemain.
3. **Gel** : dès que le compactage est décidé, la session est gelée. Tout appel d'outil est refusé, **sous-agents compris**, et les notifications des agents en arrière-plan sont retenues : plus rien ne consomme le budget restant avant le compactage.
4. **Compactage** :
   - dans **kitty** (avec le contrôle à distance activé) ou **tmux**, le plugin tape `/compact` tout seul quelques secondes après l'arrêt ;
   - ailleurs (terminal de l'IDE, panneau IA de l'IDE, application de bureau), aucune frappe n'est possible : c'est la **compaction d'inactivité** intégrée à Claude Code (`idleCompaction`, active par défaut) qui compacte la session après ~1 h d'inactivité, **avant** l'expiration du cache. Comme tout est gelé, les 2 % restants suffisent.
5. **Instructions de résumé** : pour ces compactages uniquement, quelques consignes sont ajoutées au résumé (tâche en cours et étape exacte, étapes restantes, fichiers touchés, sous-agents interrompus, consignes à conserver). Les compactages normaux ne sont pas modifiés.
6. **Reprise automatique** (kitty ou tmux) : à l'heure de réinitialisation (+2 min), si elle tombe dans vos heures de travail, le plugin tape le prompt de reprise. Il vérifie avant que Claude Code tourne toujours au premier plan du terminal (jamais de frappe dans un shell) et que vous n'avez pas déjà repris la main.
7. **Protection multi-sessions** : si une session attend son compactage, les autres sessions s'arrêtent aussi une fois le seuil atteint, pour ne pas consommer la marge réservée.

Si vous tapez vous-même un message dans une session gelée, elle reprend normalement et ne sera plus gelée jusqu'à la réinitialisation de la limite.

### Prérequis

- Claude Code récent (testé avec 2.1.346), abonnement Pro, Max ou Ultra (les limites ne sont fournies qu'aux abonnés).
- Node.js ≥ 18.
- Pour le compactage immédiat et la reprise automatique : **kitty** ou **tmux**.

### Installation

```bash
git clone <url-du-dépôt> advanced-auto-compact
```

Dans Claude Code :

```
/plugin marketplace add /chemin/vers/advanced-auto-compact
/plugin install advanced-auto-compact@advanced-auto-compact
/advanced-auto-compact:setup
```

Puis **redémarrez vos sessions Claude Code**. `setup` :
- sauvegarde `~/.claude/settings.json` en `settings.json.aac-backup` ;
- remplace la status line par l'enregistreur, en **enchaînant votre status line existante** (son affichage ne change pas) ;
- crée la configuration par défaut.

Vérifier l'état à tout moment : `/advanced-auto-compact:status`.

Désinstaller : `/advanced-auto-compact:setup --uninstall` (restaure votre status line), puis `/plugin uninstall advanced-auto-compact`.

### Configuration de kitty

Le plugin pilote kitty via son socket de contrôle à distance. Dans `~/.config/kitty/kitty.conf` :

```
allow_remote_control socket-only
listen_on unix:/tmp/kitty
```

Redémarrez kitty. kitty exporte alors `KITTY_LISTEN_ON` et `KITTY_WINDOW_ID`, que le plugin utilise pour viser la bonne fenêtre.

### Configuration

Fichier : `~/.claude/advanced-auto-compact/config.json` (créé par `setup`). Toutes les clés sont optionnelles.

| Clé | Défaut | Rôle |
|---|---|---|
| `enabled` | `true` | Active le plugin. |
| `dryRun` | `false` | Journalise les décisions sans agir. |
| `fiveHourThreshold` | `98` | Seuil (%) de la fenêtre de 5 h. |
| `weeklyThreshold` | `99` | Seuil (%) de la fenêtre hebdomadaire. |
| `minContextTokens` | `250000` | En dessous, pas de compactage. |
| `cacheMarginMinutes` | `5` | Marge exigée entre la réinitialisation et l'expiration du cache. |
| `maxReadingAgeMinutes` | `15` | Une lecture des limites plus ancienne est ignorée. |
| `workHours` | `{"start": "08:00", "end": "23:00", "days": [0,1,2,3,4,5,6]}` | Heures de travail (heure locale, `days` : 0 = dimanche). `end` < `start` = plage à cheval sur minuit. |
| `injector` | `"auto"` | `auto`, `kitty`, `tmux` ou `none`. |
| `injectDelaySeconds` | `3` | Délai avant de taper `/compact`. |
| `autoResume` | `true` | Reprise automatique après la réinitialisation. |
| `resumeDelayMinutes` | `2` | Délai après la réinitialisation avant la reprise. |
| `resumePrompt` | `"The usage limit has reset. Continue the task you were working on."` | Texte tapé pour reprendre. |
| `summaryInstructions` | `true` | Ajoute les consignes de résumé aux compactages du plugin. |
| `guardOtherSessions` | `true` | Gèle les autres sessions pendant qu'une session attend son compactage. |
| `chainStatusLine` | *(géré par setup)* | Commande de votre status line d'origine. |

Le dossier de données peut être déplacé avec la variable d'environnement `AAC_HOME`. Journal des décisions : `~/.claude/advanced-auto-compact/aac.log`.

### Limites connues

- **Sans kitty ni tmux**, le compactage arrive environ 1 h après le gel (compaction d'inactivité de Claude Code). Si d'autres usages (claude.ai, autre machine) consomment la limite entre-temps, il peut échouer. Gardez `idleCompaction` actif et laissez l'ordinateur allumé. Si votre seuil `minContextTokens` est sous 200 000, définissez aussi `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` à la même valeur.
- **Pas de reprise automatique** sans kitty ni tmux : relancez simplement la session à la main (la reprise reste bon marché car la session est compactée).
- Le pourcentage n'est mis à jour qu'après chaque réponse du modèle : une seule très grosse réponse peut dépasser le seuil d'un coup. C'est pourquoi 98 % est conseillé plutôt que 99 %.
- La requête déjà en cours au moment du gel se termine (elle ne peut pas être interrompue).
- Le texte tapé (`/compact`, prompt de reprise) s'ajoute à ce que vous auriez commencé à saisir dans la zone de prompt.

### Développement

```bash
npm test
```

Pour essayer le plugin sans l'installer : `claude --plugin-dir /chemin/vers/advanced-auto-compact`.

---

## English

Claude Code plugin that **compacts the session while the prompt cache is still warm**, right before the 5-hour or weekly usage limit is reached.

### The problem

In a long session, the 5-hour limit often hits in the middle of the work. When it resets, the prompt cache (1 hour on subscriptions) has usually expired, so the first request re-sends **the whole context uncached**, which burns a large share of the fresh window just to resume.

This plugin compacts the conversation *before* the limit, while the cache is warm, so that resuming only costs the summary.

### How it works

1. **Reading the limits**: Claude Code only gives usage limits to the *status line*. The plugin installs a small status line recorder (which keeps and chains yours) and stores the 5-hour and weekly percentages, the context size and the cache expiry.
2. **Decision**, after every tool call and at the end of every turn:
   - 5-hour window ≥ **98%** or weekly window ≥ **99%**;
   - context ≥ **250,000 tokens** (otherwise resuming is already cheap);
   - if the limit resets **before the cache expires** and **within your working hours**, no compaction: you will resume warm;
   - if the reset falls **outside working hours** (e.g. 3 a.m.), compact anyway so you can resume the next day.
3. **Freeze**: as soon as compaction is decided, the session is frozen. Every tool call is denied, **subagents included**, and background agent notifications are held back, so nothing spends the remaining budget before the compaction.
4. **Compaction**:
   - in **kitty** (with remote control enabled) or **tmux**, the plugin types `/compact` itself a few seconds after the stop;
   - elsewhere (IDE terminal, IDE AI panel, desktop app) nothing can be typed: Claude Code's built-in **idle compaction** (`idleCompaction`, on by default) compacts the session after about one hour idle, **before** the cache expires. Since everything is frozen, the remaining 2% is enough.
5. **Summary instructions**: for these compactions only, a few instructions are added to the summary (current task and exact step, remaining steps, touched files, interrupted subagents, constraints to keep). Normal compactions are left untouched.
6. **Auto-resume** (kitty or tmux): at the reset time (+2 min), if it falls within your working hours, the plugin types the resume prompt. It first checks that Claude Code still runs in the foreground of the terminal (it never types into a shell) and that you have not resumed by hand.
7. **Multi-session guard**: while one session waits for its compaction, other sessions stop too once the threshold is reached, so they do not eat the reserved margin.

If you type a message yourself in a frozen session, it resumes normally and will not freeze again until the limit resets.

### Requirements

- A recent Claude Code (tested with 2.1.346) on a Pro, Max or Ultra plan (usage limits are only reported to subscribers).
- Node.js ≥ 18.
- For immediate compaction and auto-resume: **kitty** or **tmux**.

### Installation

```bash
git clone <repository-url> advanced-auto-compact
```

In Claude Code:

```
/plugin marketplace add /path/to/advanced-auto-compact
/plugin install advanced-auto-compact@advanced-auto-compact
/advanced-auto-compact:setup
```

Then **restart your Claude Code sessions**. `setup`:
- backs up `~/.claude/settings.json` to `settings.json.aac-backup`;
- replaces the status line with the recorder, **chaining your existing status line** (what you see does not change);
- writes the default configuration.

Check the state at any time: `/advanced-auto-compact:status`.

Uninstall: `/advanced-auto-compact:setup --uninstall` (restores your status line), then `/plugin uninstall advanced-auto-compact`.

### kitty setup

The plugin drives kitty through its remote control socket. In `~/.config/kitty/kitty.conf`:

```
allow_remote_control socket-only
listen_on unix:/tmp/kitty
```

Restart kitty. kitty then exports `KITTY_LISTEN_ON` and `KITTY_WINDOW_ID`, which the plugin uses to target the right window.

### Configuration

File: `~/.claude/advanced-auto-compact/config.json` (created by `setup`). Every key is optional.

| Key | Default | Purpose |
|---|---|---|
| `enabled` | `true` | Turns the plugin on. |
| `dryRun` | `false` | Logs decisions without acting. |
| `fiveHourThreshold` | `98` | 5-hour window threshold (%). |
| `weeklyThreshold` | `99` | Weekly window threshold (%). |
| `minContextTokens` | `250000` | No compaction below this context size. |
| `cacheMarginMinutes` | `5` | Required margin between the reset and the cache expiry. |
| `maxReadingAgeMinutes` | `15` | Older limit readings are ignored. |
| `workHours` | `{"start": "08:00", "end": "23:00", "days": [0,1,2,3,4,5,6]}` | Working hours (local time, `days`: 0 = Sunday). `end` < `start` = range across midnight. |
| `injector` | `"auto"` | `auto`, `kitty`, `tmux` or `none`. |
| `injectDelaySeconds` | `3` | Delay before typing `/compact`. |
| `autoResume` | `true` | Resume automatically after the reset. |
| `resumeDelayMinutes` | `2` | Delay after the reset before resuming. |
| `resumePrompt` | `"The usage limit has reset. Continue the task you were working on."` | Text typed to resume. |
| `summaryInstructions` | `true` | Adds the summary instructions to plugin compactions. |
| `guardOtherSessions` | `true` | Freezes other sessions while one session waits for its compaction. |
| `chainStatusLine` | *(managed by setup)* | Command of your original status line. |

The data folder can be moved with the `AAC_HOME` environment variable. Decision log: `~/.claude/advanced-auto-compact/aac.log`.

### Known limitations

- **Without kitty or tmux**, compaction happens about one hour after the freeze (Claude Code's idle compaction). If other usage (claude.ai, another machine) exhausts the limit in the meantime, it can fail. Keep `idleCompaction` on and the computer awake. If your `minContextTokens` is below 200,000, also set `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` to the same value.
- **No auto-resume** without kitty or tmux: just resume the session by hand (still cheap, since it is compacted).
- The percentage only updates after each model response: one very large response can cross the threshold at once. That is why 98% is recommended over 99%.
- The request already in flight when the freeze happens still completes (it cannot be interrupted).
- Typed text (`/compact`, resume prompt) is appended to anything you had started typing in the prompt box.

### Development

```bash
npm test
```

To try the plugin without installing it: `claude --plugin-dir /path/to/advanced-auto-compact`.
