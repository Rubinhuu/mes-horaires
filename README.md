# Mes horaires

PWA perso : carte d'agent TPG (journée, tranches, courses, battements réels), mois, pénibilité et paie.

## Mise en ligne (GitHub Pages)
1. Crée un dépôt, par exemple `mes-horaires`, et mets tous les fichiers à la racine (dossier `vendor` compris).
2. Settings › Pages › Deploy from a branch › `main` / root.
3. Ouvre le lien sur ton téléphone, menu ⋮ › Ajouter à l'écran d'accueil.

## Utilisation
- Réglages › Importer des PDF : le PDF « DriverTimeCard » (plusieurs à la fois possible).
- Journée : touche une tranche pour le détail, une course pour ses arrêts, et tape le battement réel s'il diffère du PDF.
- Réglages › Sauvegarder / Restaurer : pour passer les journées de la tablette au téléphone.
- Tout reste dans le navigateur du téléphone (localStorage). Rien n'est envoyé.

## Fichiers
- `parser.js` : lecture du PDF Hastus (deux colonnes, courses, HLP, battements, coupure, notes).
- `app.js` : écrans et calculs (heures 20h–6h, samedi, dimanche, fériés genevois, pénibilité, paie).
- `colors.js` : couleurs officielles des lignes (liste tpg.ch).
- `vendor/` : pdf.js 4.10.38 (Mozilla, licence Apache 2.0).
