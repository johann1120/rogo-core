-- _plans/one-cr-store.md, Phase 6.5–6.7: the control inputs and the evidence live in the CR store's
-- document (`cr.doc.inputs`, `cr.doc.evidence`, copied by 20261110300000_cr_store_inputs and
-- 20261110301000_cr_store_evidence), the preview leases in `cr_leases` (20261110302000_cr_leases);
-- nothing reads the old tables any more.
DROP TABLE "change_requests"."cr_control_inputs";
DROP TABLE "change_requests"."cr_evidence";
DROP TABLE "change_requests"."preview_leases";
