# Blueprint Application : SailPoint Identity Request Pro

Ce document détaille l'architecture fonctionnelle, visuelle et technique de l'application **SailPoint Identity Request Pro**. Vous pouvez l'utiliser comme base de référence ou comme guide d'ingénierie pour reproduire ou étendre ce portail de demandes d'accès pour **SailPoint Identity Security Cloud (ISC)**.

---

## 1. Vue d'ensemble du Produit

**SailPoint Identity Request Pro** est une interface de demandes d'accès intelligente, interactive et hautement ergonomique conçue pour compléter l'expérience de SailPoint Identity Security Cloud. L'application résout la complexité des demandes d'accès classiques grâce à un parcours fluide en 3 étapes :

1. **Sélection des Bénéficiaires** : Recherche et sélection ciblée d'identités (individuelles ou par équipe) pour lesquelles l'accès est requis.
2. **Sélection des Accès (Catalogue Dynamique)** : Parcours filtrable des Rôles, Applications et Droits d'une organisation, avec gestion d'un panier d'achat multi-éléments.
3. **Formulaires Contextuels basés sur les Métadonnées** : Génération en temps réel de champs de formulaire conditionnels (dimensions, attributs requis, justifications avancées) basés sur les besoins spécifiques de l'accès sélectionné.
4. **Suivi des Demandes (Approbations Simulées)** : Tableau de bord de suivi avec fil d'activité interactif pour visualiser les escalades, l'état d'avancement et la simulation des approbations par les managers.

---

## 2. Branding & Identité Visuelle (Normes SailPoint)

L'interface imite fidèlement l'esthétique épurée des portails institutionnels Modern-SaaS de SailPoint (Identity Security Cloud actualisé).

### Palette de Couleurs Officielles (Brand Center)
*   **Couleurs Principales** :
    *   **White** : `#FFFFFF` (Fonds de cartes, blocs principaux)
    *   **Cobalt** : `#0033a1` (Boutons d'action, surbrillance d'états actifs, éléments primaires)
    *   **Black** : `#000000` (Textes d'en-tête principaux)
    *   **Hot Pink** : `#d60eb5` (Badges de notification, paniers d'achat, accents d'alerte secondaires)
*   **Couleurs Secondaires** :
    *   **Dark Gray** : `#415364` (Couleur de texte par défaut, corps de texte, libellés secondaires)
    *   **Aqua** : `#54c0e8` (Badges technologiques, bordures d'inputs ciblés)
    *   **Neon Green** : `#93d500` (Indicateurs de succès, validations d'approbations)
*   **Fonds de page d'en-tête** :
    *   **Slate Light Background** : `#F5F7FA` (Fond global, structure asymétrique douce)
    *   **Borders / Separators** : `#dfe3e7` (Séparations, grilles, en-têtes)

### Typographie
*   **Polices de caractères** :
    *   **Sans-Serif Principal** : `Poppins` (ou fallback `Inter`) pour les titres, boutons d'action et libellés majeurs.
    *   **Monospace** : `JetBrains Mono` pour les clés de métadonnées, codes d'identifiants (IDs) et indices de données brutes.

### Structure du Header (TopNav ISC)
*   **Fonds** : Blanc (`#FFFFFF`)
*   **Hauteur fixe** : `60px`
*   **Bordure inférieure** : `1px` solide `#dfe3e7`
*   **Logo** : Image officielle SailPoint en couleur (`sailpoint_logo_color_184x42.png` d'Asset Host) avec hauteur calée sur `25px`.
*   **Champs de Saisie du Catalogue** : Barre de recherche intégrée dans le Header réagissant aux événements de focalisation (focus) avec bordure Cobalt (`#0033a1`).

---

## 3. Architecture Technique et Flux de Données

L'application est construite sur un patron **Full-Stack (Express.js + Vite/React + TypeScript)** sécurisé.

### Flux d'Initialisation (Liaison API & Sessions)
```
[Navigateur Client (React)] 
      │ 
      ▼ (Requête GET à l'API locale)
[/api/auth/session] ──► [Serveur Express (Backend)] ──► JWT/OAuth SailPoint ISC
      │ 
      ▼ (Chargement des configurations d'identités et accès)
[App.tsx] ◄── [SailPointService.ts] (Mock de fallbacks résilients en l'absence de clés)
```

### Modèles de Données Clés (Types TypeScript)

1.  **AccessItem** (Éléments du Catalogue) :
    *   `id` : Clé unique (UUID).
    *   `name` : Nom de l'accès (ex. "Développeur AWS - Droits Élargis").
    *   `description` : Détails fonctionnels de l'accès.
    *   `type` : Type d'accès (`'ROLE' | 'ENTITLEMENT' | 'APP'`).
    *   `sourceName` : Application source liée (Exchange, AWS, Active Directory).
    *   `dimensional` : Booléen signalant si l'accès nécessite des sélections de dimensions géographiques, technologiques, etc.

2.  **Identity** (Bénéficiaires) :
    *   `id` : Identifiant SailPoint.
    *   `displayName` : Nom complet de la personne (ex. "Audrey Tilleux").
    *   `email` : Courriel professionnel.
    *   `department` : Domaine ou direction liée (ex. "Sécurité des SI").

3.  **AccessRequestStatus** (Suivi et Cycle de Vie) :
    *   `accessRequestId` : Identifiant de demande unique.
    *   `name` : Nom de la demande d'accès.
    *   `requesterName` : Auteur de la requête.
    *   `state` : État courant (`'Pending' | 'Approved' | 'Rejected' | 'Canceled'`).
    *   `created` : Horodatage d'envoi.
    *   `approvalIds` : Liste des étapes d'approbations requises (Manager, Responsable d'application).

---

## 4. Parcours Fonctionnels Majeurs

### Étape A : Tableau de Bord d'Accueil
*   **Point d'Entrée** : Bouton unique "Nouvelle Demande" ou "Demande pour mon équipe" guidant l'utilisateur.
*   **Indicateurs Graphiques (D3/Recharts)** : Panneaux d'activité récapitulant les demandes par type (Rôle, Application) et par état (Approuvé, En cours, Refusé) sous forme de beignets et graphiques linéaires.

### Étape B : Sélecteur de Bénéficiaires multiples
*   **Parcours Individuel** : Pré-sélection automatique de l'identité connectée pour accélérer la saisie.
*   **Parcours Équipe** : Permet de cocher plusieurs profils d'identités d'un département à l'aide d'interactions à base de cartes interactives (badges dynamiques cochables).

### Étape C : Catalogue & Panier d'Achat
*   **Filtres Typologiques** : Section par onglets permettant de filtrer les résultats par Applications, Rôles ou Droits directs.
*   **Icônes Identitaires** : Les applications se parent de leurs icônes cloud respectives (AWS, Active Directory, GCP, Okta, Azure) dynamiquement attribuées basé sur la source de l'accès.

### Étape D : Formulaires Contextuels Intelligents
*   **Justification Obligatoire** : Aucun accès ne peut être soumis sans justification écrite.
*   **Dimensions Dynamiques** : Si `dimensional: true` est détecté (ex. sur un Rôle), le panneau latéral déploie des menus déroulants spécifiques (ex. "Sélectionner la région géographique", "Sélectionner le sous-réseau").
*   **Vérification de sécurité** : Panneau d'avertissemement listant les contrôles internes (tests SOD, risques de sur-licence) découlant des métadonnées.

---

## 5. Scripting & Commandes de Production

Pour compiler et déployer cette architecture dans des environnements d'infrastructure distants :

*   **Mode Développement** :
    ```bash
    npm run dev
    ```
    *(Écoute et redirige les requêtes Web sur le port `3000` via l'hôte `0.0.0.0`)*.
*   **Compilation de Production** :
    ```bash
    npm run build
    ```
    *(Compile les ressources statiques React avec Vite dans `./dist` et assemble le serveur de backend Express sous format optimisé CommonJS `./dist/server.cjs`)*.
*   **Démarrage de Production** :
    ```bash
    npm stop && npm run start
    ```
