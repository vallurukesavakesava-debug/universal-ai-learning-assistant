# Security Specification — Universal AI Learning Assistant

## 1. Data Invariants
1. **Strict Ownership & PII Isolation**: A `UserProfile` document at `/users/{userId}` can only be read, created, updated, or deleted by the authenticated, email-verified user whose `request.auth.uid == userId`.
2. **Master Gate on Subcollections**: Every document under `/users/{userId}/items/{itemId}` and `/users/{userId}/searchHistory/{entryId}` requires an existing parent `/users/{userId}` owned by `request.auth.uid` on single-document operations (`get`, `create`, `update`, `delete`), and enforces `resource.data.ownerId == request.auth.uid` on `list`.
3. **Immutable Identity & Timestamps**: `ownerId` and `createdAt` can never be altered after creation. `createdAt == request.time` on create; `updatedAt == request.time` on update.
4. **Volumetric & Schema Bounds**: Every string field enforces explicit `.size()` limits matching `firebase-blueprint.json`. `tags` is strictly bounded to `<= 10` string items. Unknown/shadow keys are rejected via `keys().hasOnly(...)` and `affectedKeys().hasOnly(...)`.

## 2. The Dirty Dozen Adversarial Payloads
1. **Cross-User Profile Read**: User B attempts `get('/users/userA')` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: User with `email_verified: false` attempts `create('/users/userA')` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection on Create**: Payload adds `isAdmin: true` or `tier: "unlimited"` to `SavedStudyItem` -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Create**: User A sets `ownerId: "userB"` inside `/users/userA/items/item1` -> `PERMISSION_DENIED`.
5. **Path ID Poisoning**: Document ID contains `../evil` or 200-character junk string -> `PERMISSION_DENIED`.
6. **Client Timestamp Forgery**: Payload passes `createdAt: Timestamp(2020-01-01)` instead of `serverTimestamp()` -> `PERMISSION_DENIED`.
7. **Immutable Field Tampering**: Update attempts to change `createdAt` or `ownerId` on an existing study item -> `PERMISSION_DENIED`.
8. **Value Poisoning on Update**: Update toggles `isFavorite: "yes"` (wrong type) or sets `title` to 500 chars -> `PERMISSION_DENIED`.
9. **Unbounded Array Attack**: `tags` contains 15 items or non-string first element `[123]` -> `PERMISSION_DENIED`.
10. **Orphaned Subcollection Write**: Creating `/users/userA/items/item1` before `/users/userA` exists -> `PERMISSION_DENIED`.
11. **Oversized Content Exhaustion**: `content` exceeds 180,000 characters -> `PERMISSION_DENIED`.
12. **Blanket Collection Scraping**: User B attempts `list('/users/userA/items')` -> `PERMISSION_DENIED`.
