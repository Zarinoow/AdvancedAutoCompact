<div align="center">

# Advanced Auto Compact

**Never pay full price to resume a Claude Code session after hitting your usage limit.**

A Claude Code plugin that pauses your session and compacts it *while the prompt cache is still warm*, right before the 5-hour or weekly limit is reached. When the limit resets, you pick up where you left off and only pay for the summary.

[English](#english) · [Français](#français)

</div>

---

## English

### Why this exists

You are deep into a long Claude Code session. Subagents are running, the context is at 400k tokens, and then the **5-hour usage limit** hits.

When the limit resets, the prompt cache (one hour on subscriptions) has often expired. The first message you send re-reads **the whole conversation without cache**, and a big part of your fresh usage window goes into simply getting back to where you were.

Advanced Auto Compact sees the limit coming and acts first:

```
Without the plugin
  ██████████████████ 100%  limit hit mid-task ─── wait ───▶ reset: re-send 400k tokens uncached 💸

With the plugin
  █████████████████▌  98%  pause everything ▶ /compact while cache is warm ─── wait ───▶ reset: resume from a short summary ✅
```

### Features

- 🎯 **Smart triggers**: compacts at **98%** of the 5-hour window or **99%** of the weekly window (configurable).
- 🧊 **Hard freeze**: once the decision is made, every tool call is denied, **subagents included**, and background agents can't wake the session. Nothing eats the remaining budget.
- 🔥 **Cache-aware**: if the limit resets *before* the cache expires and during your working hours, it doesn't compact at all. You'll resume warm for free.
- 🌙 **Working hours**: if the limit resets while you're away (overnight, by default outside 8 a.m.–11 p.m.), it compacts anyway so you pick up from a clean summary.
- 📏 **Size-aware**: small conversations (under 250k tokens by default) are left alone. They're already cheap to resume.
- 🤖 **Fully automatic**: compacts the session, then sends a resume prompt when the limit resets. It goes through Claude Code's plugin API, so it works in any terminal, **JetBrains and other IDE terminals included**, with nothing to set up.
- 🧭 **Falls back when needed**: without the plugin API, it types into a [supported terminal](#supported-terminals), or else lets Claude Code's built-in idle compaction finish the job before the cache expires.
- 📝 **Better summaries**: adds a few instructions to *its own* compactions so the summary keeps the exact step, the next steps, the touched files and any interrupted subagents.
- 🛡️ **Safe by design**: hooks fail open, it never types into a plain shell, it keeps your existing status line, and a dry-run mode shows what it would do.

### Quick start

**1. Install the plugin** (in Claude Code):

```
/plugin marketplace add Zarinoow/AdvancedAutoCompact
/plugin install advanced-auto-compact@advanced-auto-compact
/advanced-auto-compact:setup
```

**2. Restart your Claude Code sessions.**

That's it. Check what the plugin sees at any time with:

```
/aac status
```

Your session is marked `plugin API active` there. If it is not, and you use **kitty or Konsole**, allow other programs to type into it, then restart the terminal:

- **kitty**: add to `~/.config/kitty/kitty.conf`:
  ```
  allow_remote_control socket-only
  listen_on unix:/tmp/kitty
  ```
- **Konsole**: add to `~/.config/konsolerc`:
  ```
  [KonsoleWindow]
  EnableSecuritySensitiveDBusAPI=true
  ```

Other terminals need nothing.

**Requirements:** Claude Code with a Pro, Max or Ultra plan (usage limits are only reported to subscribers), and Node.js 18 or later. Tested with Claude Code 2.1.354.

### How it works

1. **Reads your limits.** Claude Code only shares usage limits with the status line. `setup` installs a tiny recorder there. It stores the 5-hour and weekly percentages, the context size and the cache expiry, then shows your original status line unchanged.
2. **Decides** after every tool call and at the end of every turn:

   | Situation | What happens |
   |---|---|
   | Under 98% (5h) and 99% (weekly) | Nothing |
   | Context under 250k tokens | Nothing, resuming is already cheap |
   | Limit resets before the cache expires, during working hours | No compaction; resume is scheduled |
   | Otherwise | **Freeze and compact** |

3. **Freezes** the session: tool calls are denied for the main agent and every subagent, and background notifications are held back.
4. **Compacts** a few seconds after the stop, through the plugin API or by typing `/compact` into a [supported terminal](#supported-terminals). Failing both, Claude Code's idle compaction (on by default) compacts the frozen session after about an hour, before the cache expires.
5. **Resumes** at reset time + 2 minutes, if it falls within your working hours, by sending a resume prompt, unless you have come back since the reset. Keep the session open: if the computer was asleep, it resumes on wake-up, still within working hours.

Typing a message yourself in a frozen session always wins: you get one full turn, for example to use the last few percent. If the limit is still close when that turn ends, the session is compacted then, unless it already was for this limit. A scheduled resume is kept.

If your limit is reset early, AAC notices the drop in usage and is ready again right away.

### Supported terminals

These are only used when the plugin API is not available, or when you pick one with `/aac terminal`.

| Terminal | System | Setup | Status |
|---|---|---|---|
| kitty | Linux, macOS | remote control (see Quick start) | ✅ tested |
| Konsole | Linux | D-Bus API (see Quick start) | ✅ tested |
| tmux | any | none | ✅ tested |
| WezTerm | Linux, macOS, Windows | none | 🧪 experimental |
| iTerm2 | macOS | allow the automation prompt on first use | 🧪 experimental |
| Terminal.app | macOS | allow the automation prompt on first use | 🧪 experimental |
| Windows Terminal, PowerShell, cmd | Windows | none | 🧪 experimental |
| Any other, IDE terminals included | any | none | plugin API only, else idle compaction and no auto-resume |

The terminal is detected automatically. Inside tmux, tmux is used whatever terminal hosts it. Before typing anything, the plugin checks that Claude Code still owns that terminal, so text never lands in a plain shell. *Experimental* means the code is there but hasn't been tried on a real machine yet: feedback is welcome.

### Configuration

The easiest way is the `/aac` command:

```
/aac                       open the settings menu (↑↓ select, ←→ change, Esc close)
/aac on | off              turn the plugin on or off
/aac context               pick the minimum context on a slider (Enter saves, Esc cancels)
/aac context 300           set it to 300k tokens (300000 and 300k work too)
/aac work 8h-23h mon-fri   set your working hours in one go (also 9:00-18:00, weekdays, always)
/aac limits 95 98          5-hour and weekly thresholds
/aac resume on 5           auto resume, 5 minutes after the reset (/aac resume off to stop)
/aac work | limits | resume | compaction | advanced   open the menu on one group
/aac <setting> <value>     change any single setting, e.g. /aac terminal kitty
/aac show | reset [name|all] | help
/aac status | log [lines] | setup | uninstall
```

Changes apply right away, in every session. Without a terminal keyboard (desktop app, IDE panels), the menu has buttons instead. Hours need an `h` or a `:` (`8h-23h`), days take English or French names (`mon-fri`, `lun-ven`) or numbers (0 = Sunday).

Everything lives in `~/.claude/advanced-auto-compact/config.json` (created by `setup`), which you can also edit by hand. Every key is optional.

| Key | `/aac` | Default | What it does |
|---|---|---|---|
| `enabled` | `on` / `off` | `true` | Turns the plugin on or off. |
| `dryRun` | `dry-run` | `false` | Logs decisions without acting. Great for a first try. |
| `fiveHourThreshold` | `5h`, `limits` | `98` | 5-hour window threshold (%). |
| `weeklyThreshold` | `weekly`, `limits` | `99` | Weekly window threshold (%). |
| `minContextTokens` | `context` | `250000` | No compaction below this context size. At least `50000`: a lower value is raised to it. |
| `cacheMarginMinutes` | `cache-margin` | `5` | Required margin between the reset and the cache expiry. |
| `maxReadingAgeMinutes` | `reading-age` | `15` | Ignore limit readings older than this. |
| `workHours` | `work`, `work-start`, `work-end`, `work-days` | `{"start": "08:00", "end": "23:00", "days": [0,1,2,3,4,5,6]}` | Working hours in local time (`days`: 0 = Sunday). `end` before `start` means the range crosses midnight. |
| `injector` | `terminal` | `"auto"` | `auto` uses the plugin API, else types into the detected terminal. `plugin` never types. Or force a terminal: `tmux`, `wezterm`, `kitty`, `konsole`, `iterm2`, `apple-terminal`, `windows-console`. `none` leaves it to idle compaction. |
| `injectDelaySeconds` | `inject-delay` | `3` | Delay before compacting. |
| `autoResume` | `auto-resume`, `resume` | `true` | Resume automatically after the reset. |
| `resumeDelayMinutes` | `resume-delay`, `resume` | `2` | Delay after the reset before resuming. |
| `resumePrompt` | `resume-prompt` | `"The usage limit has reset. Continue the task you were working on."` | Text sent to resume. It can be a slash command. |
| `summaryInstructions` | `summary` | `true` | Add summary instructions to the plugin's compactions. |
| `guardOtherSessions` | `guard-others` | `true` | While one session waits for its compaction, stop other sessions at the threshold too. |

Set `AAC_HOME` to move the data folder. Every decision is logged to `~/.claude/advanced-auto-compact/aac.log`.

### Good to know

- **Without the plugin API or a supported terminal**, compaction happens about an hour after the freeze, through Claude Code's idle compaction. Keep `idleCompaction` on and your computer awake. If you set `minContextTokens` below 200,000, also set the `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` environment variable to the same value.
- **Auto-resume needs one of them too.** Otherwise, just send a message when you're back. It's cheap, because the session is compacted.
- **Why 98% and not 99%?** The percentage only updates after each model response, and compacting uses a little budget too. 98% leaves a safe margin.
- The request already in flight when the freeze happens still completes.
- With the plugin API, what you had started typing in the prompt box is kept. Text typed into a terminal is added to it.
- Claude Code only attaches `@file` mentions to typed prompts. A resume prompt with one is therefore typed in a supported terminal; elsewhere it is sent as plain text.

### Update

In a terminal:

```bash
claude plugin marketplace update advanced-auto-compact
claude plugin update advanced-auto-compact@advanced-auto-compact
```

Then restart your Claude Code sessions. `/reload-plugins` alone is not enough: it can load a newer version into the current session, but the old one comes back at the next start. `claude plugin list` shows the installed version.

### Uninstall

```
/aac uninstall
/plugin uninstall advanced-auto-compact
```

The first command restores your original status line. `setup` also keeps a backup of your settings in `~/.claude/settings.json.aac-backup`.

### Contributing

```bash
git clone https://github.com/Zarinoow/AdvancedAutoCompact.git
cd AdvancedAutoCompact
npm test                    # Node tests
claude plugin test .        # hooks module tests, run by Claude Code
claude --plugin-dir .
```

No dependencies, plain Node.js. The design notes live in [`docs/superpowers/specs`](docs/superpowers/specs/2026-12-20-advanced-auto-compact-design.md).

### License

[MIT](LICENSE)

---

## Français

### Pourquoi ce plugin

Vous êtes en pleine session Claude Code. Des sous-agents tournent, le contexte atteint 400k tokens, et la **limite d'utilisation de 5 h** tombe.

Quand elle se réinitialise, le cache de prompt (une heure sur les abonnements) a souvent expiré. Le premier message relit **toute la conversation sans cache**, et une bonne partie de la nouvelle fenêtre part juste pour revenir où vous en étiez.

Advanced Auto Compact voit la limite arriver et agit avant :

```
Sans le plugin
  ██████████████████ 100%  limite en pleine tâche ─── attente ───▶ reset : 400k tokens renvoyés sans cache 💸

Avec le plugin
  █████████████████▌  98%  tout est gelé ▶ /compact cache encore chaud ─── attente ───▶ reset : reprise depuis un court résumé ✅
```

### Fonctionnalités

- 🎯 **Déclenchement intelligent** : compacte à **98 %** de la fenêtre de 5 h ou **99 %** de la fenêtre hebdomadaire (réglable).
- 🧊 **Gel complet** : une fois la décision prise, tout appel d'outil est refusé, **sous-agents compris**, et les agents en arrière-plan ne peuvent pas relancer la session. Rien ne consomme la marge restante.
- 🔥 **Attentif au cache** : si la limite se réinitialise *avant* l'expiration du cache et pendant vos heures de travail, il ne compacte pas. Vous reprendrez à chaud, gratuitement.
- 🌙 **Heures de travail** : si la limite se réinitialise pendant votre absence (la nuit, par défaut hors de 8 h–23 h), il compacte quand même pour reprendre depuis un résumé propre.
- 📏 **Attentif à la taille** : les petites conversations (moins de 250k tokens par défaut) ne sont pas touchées. Elles sont déjà peu coûteuses à reprendre.
- 🤖 **Entièrement automatique** : compacte la session, puis envoie un prompt de reprise quand la limite se réinitialise. Il passe par l'API de plugins de Claude Code et fonctionne donc dans tous les terminaux, **y compris ceux de JetBrains et des autres IDE**, sans aucun réglage.
- 🧭 **Solutions de secours** : sans l'API de plugins, il tape dans un [terminal pris en charge](#terminaux-pris-en-charge), ou à défaut laisse la compaction d'inactivité intégrée à Claude Code terminer avant l'expiration du cache.
- 📝 **De meilleurs résumés** : ajoute quelques consignes à *ses propres* compactages pour que le résumé garde l'étape exacte, les étapes suivantes, les fichiers touchés et les sous-agents interrompus.
- 🛡️ **Sûr par conception** : les hooks n'échouent jamais de façon bloquante, il ne tape jamais dans un simple shell, il conserve votre status line et un mode essai montre ce qu'il ferait.

### Démarrage rapide

**1. Installer le plugin** (dans Claude Code) :

```
/plugin marketplace add Zarinoow/AdvancedAutoCompact
/plugin install advanced-auto-compact@advanced-auto-compact
/advanced-auto-compact:setup
```

**2. Redémarrer vos sessions Claude Code.**

C'est tout. Pour voir à tout moment ce que le plugin observe :

```
/aac status
```

Votre session y porte la mention `plugin API active`. Si ce n'est pas le cas et que vous utilisez **kitty ou Konsole**, autorisez les autres programmes à y taper du texte, puis redémarrez le terminal :

- **kitty** : ajoutez à `~/.config/kitty/kitty.conf` :
  ```
  allow_remote_control socket-only
  listen_on unix:/tmp/kitty
  ```
- **Konsole** : ajoutez à `~/.config/konsolerc` :
  ```
  [KonsoleWindow]
  EnableSecuritySensitiveDBusAPI=true
  ```

Les autres terminaux n'ont besoin de rien.

**Prérequis :** Claude Code avec un abonnement Pro, Max ou Ultra (les limites ne sont fournies qu'aux abonnés), et Node.js 18 ou plus récent. Testé avec Claude Code 2.1.354.

### Fonctionnement

1. **Lecture des limites.** Claude Code ne transmet les limites qu'à la status line. `setup` y installe un petit enregistreur. Il stocke les pourcentages 5 h et hebdo, la taille du contexte et l'expiration du cache, puis affiche votre status line d'origine sans changement.
2. **Décision** après chaque appel d'outil et à la fin de chaque tour :

   | Situation | Ce qui se passe |
   |---|---|
   | Sous 98 % (5 h) et 99 % (hebdo) | Rien |
   | Contexte sous 250k tokens | Rien, la reprise est déjà bon marché |
   | Réinitialisation avant l'expiration du cache, pendant les heures de travail | Pas de compactage ; la reprise est programmée |
   | Sinon | **Gel et compactage** |

3. **Gel** de la session : les appels d'outils sont refusés pour l'agent principal et tous les sous-agents, et les notifications en arrière-plan sont retenues.
4. **Compactage** quelques secondes après l'arrêt, par l'API de plugins ou en tapant `/compact` dans un [terminal pris en charge](#terminaux-pris-en-charge). À défaut, la compaction d'inactivité de Claude Code (active par défaut) compacte la session gelée après environ une heure, avant l'expiration du cache.
5. **Reprise** à l'heure de réinitialisation + 2 minutes, si elle tombe dans vos heures de travail, par l'envoi d'un prompt de reprise, sauf si vous êtes revenu depuis la réinitialisation. Gardez la session ouverte : si l'ordinateur était en veille, elle reprend au réveil, toujours dans les heures de travail.

Taper vous-même un message dans une session gelée a toujours le dernier mot : vous disposez d'un tour complet, par exemple pour utiliser les derniers pour cent. Si la limite est toujours proche à la fin de ce tour, la session est compactée à ce moment-là, sauf si elle l'a déjà été pour cette limite. Une reprise programmée est conservée.

Si votre limite est réinitialisée en avance, AAC détecte la baisse d'usage et redevient actif aussitôt.

### Terminaux pris en charge

Ils ne servent que si l'API de plugins n'est pas disponible, ou si vous en choisissez un avec `/aac terminal`.

| Terminal | Système | Réglage | État |
|---|---|---|---|
| kitty | Linux, macOS | contrôle à distance (voir Démarrage rapide) | ✅ testé |
| Konsole | Linux | API D-Bus (voir Démarrage rapide) | ✅ testé |
| tmux | tous | aucun | ✅ testé |
| WezTerm | Linux, macOS, Windows | aucun | 🧪 expérimental |
| iTerm2 | macOS | accepter la demande d'automatisation au premier usage | 🧪 expérimental |
| Terminal.app | macOS | accepter la demande d'automatisation au premier usage | 🧪 expérimental |
| Windows Terminal, PowerShell, cmd | Windows | aucun | 🧪 expérimental |
| Tout autre terminal, y compris ceux des IDE | tous | aucun | API de plugins seulement, sinon compaction d'inactivité sans reprise auto |

Le terminal est détecté automatiquement. Dans tmux, c'est tmux qui est utilisé, quel que soit le terminal qui l'héberge. Avant de taper quoi que ce soit, le plugin vérifie que Claude Code occupe toujours ce terminal : le texte n'atterrit jamais dans un simple shell. *Expérimental* signifie que le code est là mais n'a pas encore été essayé sur une vraie machine : les retours sont bienvenus.

### Configuration

Le plus simple est la commande `/aac` :

```
/aac                       ouvre le menu des réglages (↑↓ choisir, ←→ modifier, Échap fermer)
/aac on | off              active ou désactive le plugin
/aac context               choisit le contexte minimal sur une barre (Entrée valide, Échap annule)
/aac context 300           le règle à 300k tokens (300000 et 300k marchent aussi)
/aac work 8h-23h lun-ven   règle les heures de travail en une fois (aussi 9:00-18:00, weekdays, always)
/aac limits 95 98          seuils 5 h et hebdomadaire
/aac resume on 5           reprise auto, 5 minutes après la réinitialisation (/aac resume off pour l'arrêter)
/aac work | limits | resume | compaction | advanced   ouvre le menu sur un seul groupe
/aac <réglage> <valeur>    change n'importe quel réglage, ex. /aac terminal kitty
/aac show | reset [nom|all] | help
/aac status | log [lignes] | setup | uninstall
```

Les changements s'appliquent tout de suite, dans toutes les sessions. Sans clavier de terminal (application de bureau, panneaux des IDE), le menu propose des boutons. Les heures demandent un `h` ou un `:` (`8h-23h`), les jours acceptent les noms anglais ou français (`mon-fri`, `lun-ven`) ou des numéros (0 = dimanche).

Tout se trouve dans `~/.claude/advanced-auto-compact/config.json` (créé par `setup`), modifiable aussi à la main. Toutes les clés sont optionnelles.

| Clé | `/aac` | Défaut | Rôle |
|---|---|---|---|
| `enabled` | `on` / `off` | `true` | Active ou désactive le plugin. |
| `dryRun` | `dry-run` | `false` | Journalise les décisions sans agir. Idéal pour un premier essai. |
| `fiveHourThreshold` | `5h`, `limits` | `98` | Seuil (%) de la fenêtre de 5 h. |
| `weeklyThreshold` | `weekly`, `limits` | `99` | Seuil (%) de la fenêtre hebdomadaire. |
| `minContextTokens` | `context` | `250000` | Pas de compactage sous cette taille de contexte. Au moins `50000` : une valeur plus basse y est ramenée. |
| `cacheMarginMinutes` | `cache-margin` | `5` | Marge exigée entre la réinitialisation et l'expiration du cache. |
| `maxReadingAgeMinutes` | `reading-age` | `15` | Ignore les lectures des limites plus anciennes. |
| `workHours` | `work`, `work-start`, `work-end`, `work-days` | `{"start": "08:00", "end": "23:00", "days": [0,1,2,3,4,5,6]}` | Heures de travail en heure locale (`days` : 0 = dimanche). `end` avant `start` = plage à cheval sur minuit. |
| `injector` | `terminal` | `"auto"` | `auto` utilise l'API de plugins, sinon tape dans le terminal détecté. `plugin` ne tape jamais. Ou forcez un terminal : `tmux`, `wezterm`, `kitty`, `konsole`, `iterm2`, `apple-terminal`, `windows-console`. `none` laisse faire la compaction d'inactivité. |
| `injectDelaySeconds` | `inject-delay` | `3` | Délai avant le compactage. |
| `autoResume` | `auto-resume`, `resume` | `true` | Reprise automatique après la réinitialisation. |
| `resumeDelayMinutes` | `resume-delay`, `resume` | `2` | Délai après la réinitialisation avant la reprise. |
| `resumePrompt` | `resume-prompt` | `"The usage limit has reset. Continue the task you were working on."` | Texte envoyé pour reprendre. Ce peut être une commande slash. |
| `summaryInstructions` | `summary` | `true` | Ajoute les consignes de résumé aux compactages du plugin. |
| `guardOtherSessions` | `guard-others` | `true` | Pendant qu'une session attend son compactage, arrête aussi les autres sessions au seuil. |

La variable `AAC_HOME` permet de déplacer le dossier de données. Chaque décision est journalisée dans `~/.claude/advanced-auto-compact/aac.log`.

### Bon à savoir

- **Sans l'API de plugins ni terminal pris en charge**, le compactage arrive environ une heure après le gel, via la compaction d'inactivité de Claude Code. Gardez `idleCompaction` actif et l'ordinateur allumé. Si vous réglez `minContextTokens` sous 200 000, définissez aussi la variable d'environnement `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` à la même valeur.
- **La reprise automatique nécessite aussi l'un des deux.** Sinon, envoyez simplement un message à votre retour. C'est peu coûteux, puisque la session est compactée.
- **Pourquoi 98 % et pas 99 % ?** Le pourcentage n'est mis à jour qu'après chaque réponse du modèle, et le compactage consomme lui aussi un peu. 98 % laisse une marge sûre.
- La requête déjà en cours au moment du gel se termine.
- Avec l'API de plugins, ce que vous aviez commencé à saisir dans la zone de prompt est conservé. Le texte tapé dans un terminal s'y ajoute.
- Claude Code ne joint les mentions `@fichier` qu'aux prompts tapés. Un prompt de reprise qui en contient est donc tapé dans un terminal pris en charge ; ailleurs, il est envoyé comme simple texte.

### Mise à jour

Dans un terminal :

```bash
claude plugin marketplace update advanced-auto-compact
claude plugin update advanced-auto-compact@advanced-auto-compact
```

Redémarrez ensuite vos sessions Claude Code. `/reload-plugins` seul ne suffit pas : il peut charger une version plus récente dans la session en cours, mais l'ancienne revient au démarrage suivant. `claude plugin list` affiche la version installée.

### Désinstallation

```
/aac uninstall
/plugin uninstall advanced-auto-compact
```

La première commande restaure votre status line d'origine. `setup` garde aussi une copie de vos réglages dans `~/.claude/settings.json.aac-backup`.

### Contribuer

```bash
git clone https://github.com/Zarinoow/AdvancedAutoCompact.git
cd AdvancedAutoCompact
npm test                    # Node tests
claude plugin test .        # hooks module tests, run by Claude Code
claude --plugin-dir .
```

Aucune dépendance, du Node.js pur. Les notes de conception sont dans [`docs/superpowers/specs`](docs/superpowers/specs/2026-12-20-advanced-auto-compact-design.md).

### Licence

[MIT](LICENSE)
