# PRD: Secret Santa Draw (Privacy-First Multi-Group Edition)

## 1. Overview
A multi-group Secret Santa web application where unrelated families, offices, or friend groups can run isolated gift draws safely on the same website without overlapping identities or exposed data.

## 2. Privacy & Session Rules
- **Zero browser persistence:** Refreshing or closing the page wipes all in-memory state (`localStorage`, `sessionStorage`, and URL parameters are never used).
- **Participant Event Code Gate:** Participants cannot view the wishlist, progress bar, or roll names until they input or upload a valid **Event Code** (`secret-santa-PASS-<CODE>.txt`).
- **Organizer Admin Key Gate:** After refreshing, an organizer cannot view pending rolls, edit the wishlist, or reset draws until they input or upload their private **Admin Key** (`secret-santa-ADMIN-<CODE>.json`).
- **One-click Screen Lock:** A **Clear & Lock Screen** button lets users sharing a device wipe revealed matches immediately.

## 3. Run It
```bash
npm install
npm start      # http://localhost:3000
```
