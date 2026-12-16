-- _plans/one-cr-store.md, Phase 4.3: the asks of the person live in the CR store's document
-- (`cr.doc.asks`, copied by 20261109210000_cr_store_asks); nothing reads `person_asks` any more.
DROP TABLE "change_requests"."person_asks";
