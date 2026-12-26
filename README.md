# Surveillance stock VPS OVH (Europe) — VPS-2 & VPS-3 2027

Un bot **GitHub Actions** qui vérifie toutes les ~15 min si les **VPS-2 2027** et
**VPS-3 2027** d'OVH redeviennent disponibles dans un **datacenter européen**
(Gravelines/Strasbourg/Roubaix…), et qui **t'envoie un email** dès qu'un stock
apparaît. Il utilise un vrai navigateur headless (Playwright) car OVH n'expose
pas d'API publique fiable de stock VPS.

- Notifie **uniquement au passage** indisponible → disponible (pas de spam).
- `state.json` mémorise le dernier état (committé automatiquement par le workflow).
- Si la page ne se charge pas (challenge anti-bot, changement de design), le statut
  est « inconnu » : **aucun faux email**, et un screenshot de debug est archivé.

---

## 1. Créer le dépôt GitHub

1. Sur GitHub : **New repository** → nom au choix (ex. `ovh-vps-monitor`).
   **Recommandé : dépôt _public_** → minutes GitHub Actions **gratuites et illimitées**
   (le code ne contient aucun secret ; les identifiants SMTP restent chiffrés dans les
   « Secrets »). En privé, les 2000 min/mois gratuites seraient vite dépassées à 15 min.
2. Pousse ces fichiers dans le dépôt :

```bash
cd "C:/Users/user/Downloads/ovh-vps-monitor"
git init
git add .
git commit -m "Bot surveillance stock VPS OVH"
git branch -M main
git remote add origin https://github.com/<TON_COMPTE>/ovh-vps-monitor.git
git push -u origin main
```

## 2. Ajouter les secrets SMTP

Dépôt → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
Crée ces 6 secrets (SMTP OVH, celui que tu utilises déjà pour le site) :

| Nom | Valeur |
|---|---|
| `SMTP_HOST` | `ssl0.ovh.net` |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | ta boîte OVH complète, ex. `contact@cityshop.tn` |
| `SMTP_PASS` | le mot de passe de cette boîte |
| `MAIL_FROM` | la même boîte que `SMTP_USER` (OVH exige expéditeur = compte authentifié) |
| `MAIL_TO` | l'adresse qui reçoit l'alerte (ex. ton Gmail) |

> Important : avec OVH, l'expéditeur (`MAIL_FROM`) **doit** être la boîte authentifiée
> (`SMTP_USER`), sinon l'envoi est refusé.

## 3. Activer et tester

1. Onglet **Actions** → si demandé, clique **I understand… enable workflows**.
2. Ouvre **OVH VPS stock monitor** → **Run workflow** (lancement manuel) pour un test.
3. Regarde les logs : tu verras par ex. `VPS-2 2027 (...) -> unavailable`.
   Pour tester l'email, tu peux temporairement mettre `"available"` pour un plan
   dans `state.json`… non : l'inverse — mets `"unknown"` ne déclenche rien. Pour un
   vrai test d'envoi, le plus simple est d'attendre une vraie dispo, ou de forcer en
   modifiant provisoirement le code (voir plus bas).

Ensuite, il tourne tout seul toutes les 15 min.

---

## Réglages

- **Fréquence** : dans `.github/workflows/ovh-vps-monitor.yml`, ligne
  `- cron: "*/15 * * * *"`. Ex. toutes les 10 min → `*/10 * * * *`.
  (GitHub applique un minimum de 5 min et peut retarder les runs en période de charge.)
- **Quels VPS surveiller** : dans `check.mjs`, tableau `PLANS`
  (`vps-2027-model1` = VPS-1, `model2` = VPS-2, `model3` = VPS-3, `model4` = VPS-4).
- **Autre région** : le script cible l'onglet « Europe ». Pour viser l'Amérique du Nord,
  remplace `'Europe'` par `'Amérique du Nord'` dans `clickEurope()`.

## Test d'envoi d'email (optionnel)

Pour vérifier que le SMTP marche sans attendre un vrai stock, remplace dans `check.mjs`
la ligne `if (status === 'available' && prev !== 'available')` par
`if (true)` **le temps d'un run manuel**, puis **remets-la** ensuite.

## Limites (à connaître)

- Ce n'est pas « à la seconde » : OVH ne publie pas de flux temps réel ni d'alerte VPS.
  On **sonde** toutes les ~15 min — c'est quasi-instantané en pratique.
- OVH peut changer sa page ou renforcer sa protection anti-bot : si ça casse, les runs
  passeront en « inconnu » (pas de faux positif) et tu verras les screenshots de debug
  dans les artefacts du run. Préviens-moi, j'ajusterai le sélecteur.
- GitHub **désactive** les workflows planifiés après **60 jours sans activité** sur le
  dépôt : un petit commit de temps en temps (ou le commit automatique de `state.json`)
  suffit à le garder actif.
- Reste poli avec OVH : 15 min est raisonnable, ne descends pas trop bas.
