# File de préparation Prenot@Mi

Page statique qui garde prêtes les informations d'une demande de Dichiarazione di Valore et vous alerte à 00:00.
Vous vous connectez, remplissez et validez vous-même sur Prenot@Mi.

## Ce que la page ne fait pas

- **Aucune connexion à Prenot@Mi**, ni à minuit ni à un autre moment. Le bouton « Ouvrir Prenot@Mi » est un simple lien.
- **Aucun remplissage, aucune soumission, aucun contournement de CAPTCHA.**
- **Aucune exécution serveur.** GitHub Pages ne sert que des fichiers. Si la page est fermée ou l'appareil en veille à 00:00, rien ne sonne ; le passage est rattrapé à la réouverture, avec le retard affiché.
- **Aucune garantie de créneau**, ni sur l'heure à laquelle le consulat en publie.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Page et politique de sécurité (CSP) qui bloque toute connexion externe |
| `styles.css` | Mise en forme, claire et sombre |
| `app.js` | Calcul de 00:00, file, alerte, chiffrement, interface |
| `app.test.js` | Tests automatiques (facultatif en ligne) |

## Mettre en ligne sur GitHub Pages

1. Créer un dépôt et y placer ces fichiers à la racine.
2. **Settings > Pages > Deploy from a branch**, puis `main` et `/ (root)`.
3. Ouvrir `https://VOTRE-COMPTE.github.io/VOTRE-DEPOT/`.

Ne déposez jamais vos exports JSON dans le dépôt, même chiffrés.

En local : `python -m http.server 8000`, puis `http://localhost:8000`.

## Utilisation

1. Ajouter une fiche : passeport, donnée complémentaire, prérequis vérifiés. Pas de mot de passe.
2. Garder « Valable toute date », ou décocher pour choisir un jour précis.
3. Vérifier le fuseau. Par défaut : `Africa/Tunis`.
4. Cliquer sur **Activer et tester** pour le son et les notifications.
5. Avant minuit : page ouverte, appareil branché, veille désactivée.
6. À 00:00, copier les informations depuis le récapitulatif, puis consigner le résultat dans l'historique.

### États d'une fiche

| État | Signification |
|---|---|
| Attend 00:00 | Complète, passera à PRÊT au prochain 00:00 |
| À compléter | Un prérequis manque : signalée à 00:00, mais pas PRÊT |
| PRÊT | 00:00 est passé. Reste PRÊT jusqu'à ce que vous consigniez une tentative |
| En pause | Ignorée à 00:00 |
| Date passée | Fiche datée dont le jour a déjà commencé. Elle est conservée |
| Terminée | « Créneau réservé » a été consigné |

### Tunis ou Rome ?

La Tunisie reste à UTC+1 toute l'année. En hiver, 00:00 tombe au même moment à Tunis et à Rome.
**En été, 00:00 à Rome correspond à 23:00 à Tunis.** Si votre consulat suit l'heure italienne, choisissez `Europe/Rome`.
La page affiche l'heure équivalente à Rome et sur votre appareil.

## Tester le passage à 00:00

- **Simuler dans 10 s** : décompte, puis alerte complète.
- **Aperçu immédiat** : affiche tout de suite le récapitulatif.

La simulation utilise le même code que le vrai minuit, avec une horloge décalée et une copie des fiches. Rien n'est enregistré.
Si la file est vide, une fiche fictive est utilisée. Si le vrai minuit arrive pendant une simulation, il est prioritaire.

Tests automatiques (Node.js 20 ou plus, sans dépendance) :

```
node --test
```

Ils couvrent Tunis, Rome, les changements d'heure, la veille prolongée, les fiches datées et le chiffrement.

## Données et sécurité

- **Dans le navigateur, les fiches sont en clair** (`localStorage`), passeport compris. Évitez les ordinateurs partagés.
- **Toutes vos pages `VOTRE-COMPTE.github.io` partagent ce stockage.** N'y publiez pas de code auquel vous ne faites pas confiance, ou utilisez un domaine dédié.
- **Export** : AES-256-GCM, clé dérivée de votre phrase secrète par PBKDF2-SHA-256 (600 000 itérations). Phrase perdue, fichier irrécupérable.
- **Import** : remplace la file actuelle, après confirmation.
- **Tout effacer** : supprime les données de ce navigateur. Une page web ne peut pas garantir l'effacement physique du disque, ni supprimer vos exports ou le contenu du presse-papiers.
- Les notifications n'affichent jamais le numéro de passeport.

## Limites des navigateurs

- Le son exige un clic après chaque chargement de la page.
- Chrome sur Android n'affiche pas les notifications de cette page. Le son et le récapitulatif fonctionnent si elle est au premier plan.
- « Garder l'écran allumé » ne marche que si l'onglet est visible, et n'empêche pas la fermeture du capot.
- Un navigateur mobile peut suspendre un onglet en arrière-plan : laissez la page affichée.
- L'heure est celle de votre appareil. Activez sa synchronisation automatique.
