# Données de la démo

**Les données utilisées dans la démo d'origine sont internes à BNP Paribas. Elles ne sont pas incluses dans cette copie. Pour réutiliser la démo, remplacez-les par vos propres données fictives ou autorisées.**

`npm run generate:sample` crée `sample/instructions.csv` et `sample/audit-trail.csv`, entièrement fictifs, sans lire aucun fichier client. Ces fichiers locaux ne doivent pas être inclus automatiquement dans une archive de partage : régénérez-les sur la machine destinataire.

Pour un autre jeu de données, utilisez un dossier distinct et configurez `SEED_DATA_DIR` dans votre `.env`. Les noms de colonnes attendus sont décrits dans le README principal. Ne placez pas de dumps ou d'exports BNP dans cette distribution.
