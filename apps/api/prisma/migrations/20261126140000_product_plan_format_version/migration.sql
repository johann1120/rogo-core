-- Retained records are legacy history; new owners explicitly write version 2.
ALTER TABLE product.plan_checks ADD COLUMN format_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE product.plan_filings ADD COLUMN format_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE product.plan_checks ADD CONSTRAINT plan_checks_format_version_check CHECK (format_version IN (1, 2));
ALTER TABLE product.plan_filings ADD CONSTRAINT plan_filings_format_version_check CHECK (format_version IN (1, 2));
