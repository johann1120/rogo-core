DELETE FROM "platform"."setting_overrides"
WHERE "key" IN (
  'review-and-ship.independence.l1',
  'review-and-ship.independence.l2',
  'review-and-ship.independence.l3'
);
