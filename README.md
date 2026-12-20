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
- 🌙 **Working hours**: if the reset falls at 3 a.m., it compacts anyway so you can pick up the next morning.
- 📏 **Size-aware**: small conversations (under 250k tokens by default) are left alone. They're already cheap to resume.
- ⌨️ **Fully automatic in kitty and tmux**: types `/compact` for you, then types a resume prompt when the limit resets.
- 🧭 **Works everywhere else too**: in IDE terminals, IDE chat panels and the desktop app, it freezes the session and lets Claude Code's built-in idle compaction finish the job before the cache expires.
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

**3. (Recommended) Using kitty?** Enable remote control in `~/.config/kitty/kitty.conf`, then restart kitty:

```
allow_remote_control socket-only
listen_on unix:/tmp/kitty
```

That's it. Check what the plugin sees at any time with:

```
/advanced-auto-compact:status
```

**Requirements:** Claude Code with a Pro, Max or Ultra plan (usage limits are only reported to subscribers), and Node.js 18 or later. Tested with Claude Code 2.1.346.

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
4. **Compacts**: in kitty or tmux it types `/compact` a few seconds after the stop. Elsewhere, Claude Code's idle compaction (on by default) compacts the frozen session after about an hour, before the cache expires.
5. **Resumes** (kitty or tmux): at reset time + 2 minutes, if it falls within your working hours, it types a resume prompt. It first checks that Claude Code is still running in that terminal and that you haven't already come back.

Typing a message yourself in a frozen session always wins: the session continues and won't freeze again until the limit resets.

### Configuration

Everything lives in `~/.claude/advanced-auto-compact/config.json` (created by `setup`). Every key is optional.

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | Turns the plugin on or off. |
| `dryRun` | `false` | Logs decisions without acting. Great for a first try. |
| `fiveHourThreshold` | `98` | 5-hour window threshold (%). |
| `weeklyThreshold` | `99` | Weekly window threshold (%). |
| `minContextTokens` | `250000` | No compaction below this context size. |
| `cacheMarginMinutes` | `5` | Required margin between the reset and the cache expiry. |
| `maxReadingAgeMinutes` | `15` | Ignore limit readings older than this. |
| `workHours` | `{"start": "08:00", "end": "23:00", "days": [0,1,2,3,4,5,6]}` | Working hours in local time (`days`: 0 = Sunday). `end` before `start` means the range crosses midnight. |
| `injector` | `"auto"` | How to type into the terminal: `auto`, `kitty`, `tmux` or `none`. |
| `injectDelaySeconds` | `3` | Delay before typing `/compact`. |
| `autoResume` | `true` | Resume automatically after the reset. |
| `resumeDelayMinutes` | `2` | Delay after the reset before resuming. |
| `resumePrompt` | `"The usage limit has reset. Continue the task you were working on."` | Text typed to resume. |
| `summaryInstructions` | `true` | Add summary instructions to the plugin's compactions. |
| `guardOtherSessions` | `true` | While one session waits for its compaction, stop other sessions at the threshold too. |

Set `AAC_HOME` to move the data folder. Every decision is logged to `~/.claude/advanced-auto-compact/aac.log`.

### Good to know

- **Without kitty or tmux**, compaction happens about an hour after the freeze, through Claude Code's idle compaction. Keep `idleCompaction` on and your computer awake. If you set `minContextTokens` below 200,000, also set the `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` environment variable to the same value.
- **Auto-resume needs kitty or tmux.** Elsewhere, just send a message when you're back. It's cheap, because the session is compacted.
- **Why 98% and not 99%?** The percentage only updates after each model response, and compacting uses a little budget too. 98% leaves a safe margin.
- The request already in flight when the freeze happens still completes.
- Typed text (`/compact`, the resume prompt) is added to whatever you had started typing in the prompt box.

### Uninstall

```
/advanced-auto-compact:setup --uninstall
/plugin uninstall advanced-auto-compact
```

The first command restores your original status line. `setup` also keeps a backup of your settings in `~/.claude/settings.json.aac-backup`.

### Contributing

```bash
git clone https://github.com/Zarinoow/AdvancedAutoCompact.git
cd AdvancedAutoCompact
npm test
claude --plugin-dir .
```

No dependencies, plain Node.js. The design notes live in [`docs/superpowers/specs`](docs/superpowers/specs/2026-12-20-advanced-auto-compact-design.md).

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
- 🌙 **Heures de travail** : si la réinitialisation tombe à 3 h du matin, il compacte quand même pour reprendre le lendemain.
- 📏 **Attentif à la taille** : les petites conversations (moins de 250k tokens par défaut) ne sont pas touchées. Elles sont déjà peu coûteuses à reprendre.
- ⌨️ **Entièrement automatique dans kitty et tmux** : tape `/compact` pour vous, puis un prompt de reprise quand la limite se réinitialise.
- 🧭 **Fonctionne aussi ailleurs** : dans le terminal de l'IDE, le panneau IA de l'IDE ou l'application de bureau, il gèle la session et laisse la compaction d'inactivité intégrée à Claude Code terminer avant l'expiration du cache.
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

**3. (Conseillé) Vous utilisez kitty ?** Activez le contrôle à distance dans `~/.config/kitty/kitty.conf`, puis redémarrez kitty :

```
allow_remote_control socket-only
listen_on unix:/tmp/kitty
```

C'est tout. Pour voir à tout moment ce que le plugin observe :

```
/advanced-auto-compact:status
```

**Prérequis :** Claude Code avec un abonnement Pro, Max ou Ultra (les limites ne sont fournies qu'aux abonnés), et Node.js 18 ou plus récent. Testé avec Claude Code 2.1.346.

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
4. **Compactage** : dans kitty ou tmux, il tape `/compact` quelques secondes après l'arrêt. Ailleurs, la compaction d'inactivité de Claude Code (active par défaut) compacte la session gelée après environ une heure, avant l'expiration du cache.
5. **Reprise** (kitty ou tmux) : à l'heure de réinitialisation + 2 minutes, si elle tombe dans vos heures de travail, il tape un prompt de reprise. Il vérifie d'abord que Claude Code tourne toujours dans ce terminal et que vous n'êtes pas déjà revenu.

Taper vous-même un message dans une session gelée a toujours le dernier mot : la session continue et ne sera plus gelée avant la réinitialisation de la limite.

### Configuration

Tout se trouve dans `~/.claude/advanced-auto-compact/config.json` (créé par `setup`). Toutes les clés sont optionnelles.

| Clé | Défaut | Rôle |
|---|---|---|
| `enabled` | `true` | Active ou désactive le plugin. |
| `dryRun` | `false` | Journalise les décisions sans agir. Idéal pour un premier essai. |
| `fiveHourThreshold` | `98` | Seuil (%) de la fenêtre de 5 h. |
| `weeklyThreshold` | `99` | Seuil (%) de la fenêtre hebdomadaire. |
| `minContextTokens` | `250000` | Pas de compactage sous cette taille de contexte. |
| `cacheMarginMinutes` | `5` | Marge exigée entre la réinitialisation et l'expiration du cache. |
| `maxReadingAgeMinutes` | `15` | Ignore les lectures des limites plus anciennes. |
| `workHours` | `{"start": "08:00", "end": "23:00", "days": [0,1,2,3,4,5,6]}` | Heures de travail en heure locale (`days` : 0 = dimanche). `end` avant `start` = plage à cheval sur minuit. |
| `injector` | `"auto"` | Comment taper dans le terminal : `auto`, `kitty`, `tmux` ou `none`. |
| `injectDelaySeconds` | `3` | Délai avant de taper `/compact`. |
| `autoResume` | `true` | Reprise automatique après la réinitialisation. |
| `resumeDelayMinutes` | `2` | Délai après la réinitialisation avant la reprise. |
| `resumePrompt` | `"The usage limit has reset. Continue the task you were working on."` | Texte tapé pour reprendre. |
| `summaryInstructions` | `true` | Ajoute les consignes de résumé aux compactages du plugin. |
| `guardOtherSessions` | `true` | Pendant qu'une session attend son compactage, arrête aussi les autres sessions au seuil. |

La variable `AAC_HOME` permet de déplacer le dossier de données. Chaque décision est journalisée dans `~/.claude/advanced-auto-compact/aac.log`.

### Bon à savoir

- **Sans kitty ni tmux**, le compactage arrive environ une heure après le gel, via la compaction d'inactivité de Claude Code. Gardez `idleCompaction` actif et l'ordinateur allumé. Si vous réglez `minContextTokens` sous 200 000, définissez aussi la variable d'environnement `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` à la même valeur.
- **La reprise automatique nécessite kitty ou tmux.** Ailleurs, envoyez simplement un message à votre retour. C'est peu coûteux, puisque la session est compactée.
- **Pourquoi 98 % et pas 99 % ?** Le pourcentage n'est mis à jour qu'après chaque réponse du modèle, et le compactage consomme lui aussi un peu. 98 % laisse une marge sûre.
- La requête déjà en cours au moment du gel se termine.
- Le texte tapé (`/compact`, le prompt de reprise) s'ajoute à ce que vous aviez commencé à saisir dans la zone de prompt.

### Désinstallation

```
/advanced-auto-compact:setup --uninstall
/plugin uninstall advanced-auto-compact
```

La première commande restaure votre status line d'origine. `setup` garde aussi une copie de vos réglages dans `~/.claude/settings.json.aac-backup`.

### Contribuer

```bash
git clone https://github.com/Zarinoow/AdvancedAutoCompact.git
cd AdvancedAutoCompact
npm test
claude --plugin-dir .
```

Aucune dépendance, du Node.js pur. Les notes de conception sont dans [`docs/superpowers/specs`](docs/superpowers/specs/2026-12-20-advanced-auto-compact-design.md).
