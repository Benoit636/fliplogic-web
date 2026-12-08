# Rendez-vous à partir des posts de véhicules

*English version: [`APPOINTMENTS.md`](APPOINTMENTS.md).*

Chaque véhicule de l’inventaire a son propre **lien de rendez-vous**. Le client clique le lien dans le post,
remplit un court formulaire (français ou anglais) et la demande arrive :

- par **courriel** au directeur des ventes (avec le numéro de stock) ;
- dans l’onglet **Appointments** de Dealer Social, avec le statut **Request received** (demande reçue), puis
  **Appointment confirmed** (rendez-vous confirmé) une fois que vous avez appelé le client.

Fonctionne **sans feed D2C et sans CRM** : un véhicule saisi à la main a son lien comme les autres.

> L’interface de Dealer Social est en anglais ; les noms de boutons sont donnés tels qu’ils apparaissent à l’écran.

---

## 1. Préparation (une seule fois)

| Étape | Qui | Où |
| --- | --- | --- |
| L’application est en ligne à une adresse publique **https** | Responsable de la plateforme | Render (ou autre hébergeur), voir [`DEPLOY.md`](DEPLOY.md) |
| `APP_URL` = cette adresse exacte (les liens de rendez-vous l’utilisent) | Responsable de la plateforme | Variables d’environnement du serveur |
| Envoi des courriels : `RESEND_API_KEY` et `EMAIL_FROM` | Responsable de la plateforme | Variables d’environnement du serveur |
| Adresse du directeur des ventes | Dealer Admin | **Accounts & Settings → Appointment requests are emailed to** |
| Lien automatique dans les posts Facebook (coché par défaut) | Dealer Admin | **Accounts & Settings → Add a “📅 Book a test drive” link…** |
| Politique de confidentialité complétée (nom légal, adresse, courriel) | Responsable de la plateforme | Page `/privacy` (le formulaire y renvoie) |

**Courriels (Resend).** Sans clé, rien n’est envoyé : le courriel est seulement écrit dans le journal du serveur,
et la demande affiche « ⚠️ email not sent ». Pour envoyer à n’importe quelle adresse, Resend demande de **vérifier
un domaine** (quelques enregistrements DNS ajoutés par la personne qui gère le domaine). Sans domaine vérifié,
Resend n’envoie qu’à l’adresse du compte Resend lui-même : c’est suffisant pour un premier test.

Si aucune adresse n’est inscrite dans les paramètres, les demandes sont envoyées à **tous les Dealer Admins**.

---

## 2. Créer un post avec le lien de rendez-vous

1. **Le véhicule doit être dans l’inventaire.** S’il n’y est pas : **Inventory → + Add vehicle**, entrez au moins
   l’année, la marque, le modèle, le prix et le numéro de stock, puis enregistrez. Le lien est créé automatiquement.
2. **Create Post** → sous *Or start from a vehicle in stock*, tapez le numéro de stock et touchez le véhicule.
3. Choisissez l’objectif (Fresh Arrival, Price Drop…), vérifiez les détails, ajoutez des photos → **Create my post**.
4. Vérifiez la légende Facebook : la dernière ligne est
   `📅 Prenez rendez-vous / Book a test drive : https://…/rdv/…?src=facebook`
   (en français seulement, en anglais seulement, ou les deux selon la langue choisie).
5. **Approve** (Dealer Admin), puis **My Posts → Ready to post** : **Copy caption**, **Save image**, publiez sur la
   **page Facebook de test**, puis **I posted it**.
6. Ouvrez le post sur Facebook, touchez le lien : le formulaire doit afficher le bon véhicule.

**Instagram** : les liens dans les légendes Instagram ne sont pas cliquables. Dans **Inventory**, touchez
**📅 Booking link** sur le véhicule → **Copy for Instagram**, puis ajoutez le lien à une **story** avec l’autocollant
**Lien**. (Le lien « pour Instagram » permet de savoir que la demande vient d’Instagram.)

**Messenger, courriel, texto** : même bouton → **Copy other link**.

Un véhicule **vendu** ou retiré de l’inventaire n’a plus de lien dans les nouveaux posts, et son formulaire affiche
« Ce véhicule n’est plus disponible » avec votre numéro de téléphone.

---

## 3. Suivre les demandes

1. Un courriel arrive : *Demande de RDV / Appointment request – #800205V – 2022 Acura TLX Premium*, avec le nom,
   le téléphone, le courriel, le moment souhaité et la langue du client.
2. Dans Dealer Social : **Appointments** (le chiffre à côté = demandes à traiter). Onglets **Request received**,
   **Confirmed**, **All**.
3. Appelez le client (touchez le numéro). Une fois le moment convenu : **Confirm…** → inscrivez la date et l’heure
   convenues (heure de Moncton) → **Mark confirmed**. Votre nom et l’heure sont enregistrés.
4. Erreur ? **Back to received**. Demande inutile ou client qui demande l’effacement de ses données : **Delete**.

Seuls les **Dealer Admins** voient l’onglet Appointments et les coordonnées des clients. Le personnel (Dealer Staff)
crée les posts mais ne voit pas les demandes.

---

## 4. Confidentialité (LPRPDE et LCAP)

- Le client doit cocher la case « … peut me contacter … au sujet de cette demande ». Sans elle, rien n’est envoyé.
- Une **deuxième case, facultative**, permet de recevoir des offres par courriel. Ne lui envoyez des offres que si
  la demande affiche **OK for offers**.
- Le texte exact du consentement est enregistré avec chaque demande, avec la date et l’heure.
- Les demandes sont **supprimées automatiquement après 12 mois** (`APPOINTMENT_RETENTION_DAYS` pour changer).
- Les demandes font partie de l’export de données (**Accounts & Settings → Export everything**).

Faites valider le texte du consentement et la page de confidentialité par votre responsable de la conformité
avant la mise en service publique.

---

## 5. Si quelque chose ne marche pas

| Problème | À vérifier |
| --- | --- |
| Pas de ligne 📅 dans la légende | Le post a été créé **à partir d’un véhicule de l’inventaire** ? La case « Add a 📅 … link » est cochée ? Le véhicule est disponible (pas vendu) ? |
| Le lien ouvre une page d’erreur | `APP_URL` est la bonne adresse publique ? Le véhicule a été supprimé ? |
| « ⚠️ email not sent » sur la demande | `RESEND_API_KEY` est configuré ? Le domaine d’envoi est vérifié chez Resend ? Regardez le journal du serveur. |
| Le courriel est dans les pourriels | Ajoutez l’adresse d’envoi aux expéditeurs approuvés d’Outlook ; vérifiez le domaine chez Resend (SPF/DKIM). |
| Le client voit « Trop de demandes » | Plus de 20 envois en 15 minutes depuis la même connexion (protection anti-robots). Attendre 15 minutes. |

---

## 6. Plan de test sur 7 jours (page Facebook de test seulement)

Rien n’est publié sur la page réelle de Volkswagen Moncton pendant ce test. Notez chaque essai dans un tableau
(date, appareil, langue, véhicule, résultat, problème).

| Jour | Test | Réussi si… |
| --- | --- | --- |
| **1. Mise en place** | Application en ligne, `APP_URL` et courriel configurés, adresse du directeur inscrite. Ajouter **3 véhicules à la main** (sans CSV ni feed). Ouvrir chaque **📅 Booking link → Open the form**. | Les 3 formulaires s’ouvrent avec le bon véhicule. Une demande test fait arriver un courriel. |
| **2. Liens dans les posts** | 3 posts sur la **page de test** : un en français, un en anglais, un bilingue. Toucher chaque lien depuis l’app Facebook sur **iPhone** et **Android**. Une story Instagram de test avec le lien. | Le formulaire s’ouvre dans le navigateur intégré de Facebook et d’Instagram, avec le bon véhicule, dans les deux langues ; rien ne déborde de l’écran. |
| **3. Demandes et courriels** | **10 demandes** envoyées par des collègues (français et anglais, téléphones et ordinateur, Wi-Fi du magasin et données cellulaires). | 10 sur 10 dans **Appointments** ; 10 courriels sur 10 reçus en moins de 2 minutes, pas dans les pourriels, avec le bon numéro de stock et la bonne heure. |
| **4. Statuts** | Confirmer 5 demandes avec une heure différente de celle demandée ; laisser les 5 autres. Un deuxième Dealer Admin vérifie de son côté. | Les onglets et le compteur sont exacts pour les deux personnes ; l’heure confirmée et le nom de qui a confirmé sont justes. **Back to received** fonctionne. |
| **5. Cas limites** | Envoyer sans cocher le consentement, avec un téléphone sans indicatif, un courriel invalide, une date passée, une date dans 3 mois ; marquer un véhicule **Sold** puis ouvrir son lien ; toucher deux fois **Envoyer** ; modifier une lettre du lien. | Chaque cas est refusé avec un message clair dans la bonne langue ; le véhicule vendu affiche « n’est plus disponible » ; le double envoi ne crée qu’une demande et un courriel ; le lien modifié affiche « lien non valide ». |
| **6. Accès et données** | Se connecter comme **Dealer Staff** ; redémarrer le serveur ; supprimer une demande ; faire un export. | Le personnel ne voit pas l’onglet Appointments ; rien n’est perdu au redémarrage ; la demande supprimée disparaît ; l’export contient les demandes. |
| **7. Bilan** | Relire le tableau des essais ; compter les problèmes. | Liens 100 %, courriels 100 %, statuts 100 %. **Décision** : passer à la page réelle seulement avec l’accord explicite de Benoit, puis déverrouillage de la page par le responsable de la plateforme. |
